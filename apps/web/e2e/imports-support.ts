import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { expect, test, type Page, type Route } from '@playwright/test';
import type { ImportSummary } from '@shipde/contracts';

// Harness for FEAT-COM-04 Slice B1a (AC-COM-04-10c): real esbuild-bundled
// ImportsScreen against stubbed /api/v1/imports/upload responses. Fails on page errors,
// console errors, foreign/failed requests, and undeclared HTTP 4xx/5xx responses.
export const ORIGIN = 'http://imports.test';
export const API_PREFIX = `${ORIGIN}/api/v1/imports`;
const FULL_HASH = 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0';

export function makeSummary(overrides: Partial<ImportSummary> = {}): ImportSummary {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    merchant_id: '22222222-2222-4222-8222-222222222222',
    template_type: 'branches',
    file_name: 'chi-nhanh-thang-12.csv',
    file_size: 2048,
    file_hash: FULL_HASH,
    mime_type: 'text/csv',
    status: 'STAGED',
    revision: 2,
    total_rows: 10,
    valid_rows: 9,
    error_rows: 0,
    warning_rows: 1,
    created_at: '2026-12-02T09:30:00.000Z',
    updated_at: '2026-12-02T09:31:00.000Z',
    ...overrides,
  };
}

export const errorEnvelope = (
  status: number,
  code: string,
  correlationId: string,
  extra: Record<string, unknown> = {}
) => ({
  status,
  json: {
    error: {
      code,
      message: 'BACKEND_DIAGNOSTIC_SECRET_TEXT',
      ...extra,
    },
    meta: { correlation_id: correlationId },
  },
});

export const detailEnvelope = (
  imp: ImportSummary,
  revisions: ImportSummary[] = [imp],
  status = 200,
  correlationId = 'corr-detail'
) => ({
  status,
  json: {
    success: true,
    data: {
      import: imp,
      mapping: [],
      preview_rows: [],
      revisions,
    },
    meta: { correlation_id: correlationId },
  },
});

let bundleScript: string | null = null;
let tokenCss: string | null = null;

async function ensureBundle(): Promise<{ bundleScript: string; tokenCss: string }> {
  if (bundleScript !== null && tokenCss !== null) {
    return { bundleScript, tokenCss };
  }
  const webRoot = resolve(process.cwd());
  const globalsRaw = readFileSync(resolve(webRoot, 'src/app/globals.css'), 'utf8');
  const css = globalsRaw.replace(/@import[^;]+;/g, '');
  const cacheDir = resolve(webRoot, 'node_modules', '.cache');
  mkdirSync(cacheDir, { recursive: true });
  const entry = resolve(cacheDir, `imports-entry-${process.pid}-${Date.now()}.tsx`);
  writeFileSync(
    entry,
    `import React from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider } from '../../src/context/AuthContext';
import { ImportsScreen } from '../../src/features/imports';
const screen = <AuthProvider><ImportsScreen /></AuthProvider>;
let root = createRoot(document.getElementById('root')!);
root.render(screen);
// Simulates AppShell remounting the page (same module instance, fresh React tree).
(window as unknown as { __remountImports: () => void }).__remountImports = () => {
  root.unmount();
  root = createRoot(document.getElementById('root')!);
  root.render(screen);
};
`,
    'utf8'
  );
  let script: string;
  try {
    script = execFileSync(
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
  bundleScript = script;
  tokenCss = css;
  return { bundleScript: script, tokenCss: css };
}

interface PageTracker {
  problems: string[];
  allowedStatuses: number[];
}

const trackers = new WeakMap<Page, PageTracker>();

export function allowStatuses(page: Page, ...statuses: number[]): void {
  trackers.get(page)!.allowedStatuses.push(...statuses);
}

/** Stores a signed-in session the way AuthContext does (another tab may call this too). */
export async function signIn(page: Page, token: string, merchantId: string): Promise<void> {
  await page.evaluate(
    ([t, m]) => {
      localStorage.setItem('shipde_token', t);
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: m, name: 'Shop' }));
      localStorage.setItem('shipde_user', JSON.stringify({ id: 'u-1', full_name: 'Operator' }));
    },
    [token, merchantId]
  );
}

export async function mountScreen(page: Page, token = 'test-token'): Promise<void> {
  const { bundleScript: script } = await ensureBundle();
  await page.goto(`${ORIGIN}/`);
  await signIn(page, token, 'merchant-a');
  await page.addScriptTag({ content: script });
}

export type Upload = {
  key: string | undefined;
  auth: string | undefined;
  body: Record<string, unknown>;
};
export type Reply = (route: Route) => Promise<void> | void;

/** Routes POST /upload to `reply.current`, recording every Idempotency-Key, token and body. */
export async function stubUpload(page: Page, reply: { current: Reply }): Promise<Upload[]> {
  const uploads: Upload[] = [];
  await page.route(`${API_PREFIX}/upload`, async (route) => {
    const headers = route.request().headers();
    uploads.push({
      key: headers['idempotency-key'],
      auth: headers.authorization,
      body: route.request().postDataJSON() as Record<string, unknown>,
    });
    await reply.current(route);
  });
  return uploads;
}

export async function choose(page: Page, name: string): Promise<void> {
  await page.getByLabel('Chọn tệp CSV chi nhánh').setInputFiles({
    name,
    mimeType: 'text/csv',
    buffer: Buffer.from(`branch_code,branch_name\n${name},Chi nhanh\n`, 'utf8'),
  });
  await expect(page.getByTestId('upload-selected')).toContainText(name);
}

export function registerImportsHarness(): void {
  test.beforeAll(async () => {
    await ensureBundle();
  });

  test.beforeEach(async ({ page }) => {
    const { tokenCss: css } = await ensureBundle();
    const tracker: PageTracker = { problems: [], allowedStatuses: [] };
    trackers.set(page, tracker);

    page.on('pageerror', (err) => tracker.problems.push(`pageerror: ${err.message}`));
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) {
        tracker.problems.push(`console: ${msg.text()}`);
      }
    });
    page.on('request', (req) => {
      const url = req.url();
      if (new URL(url).origin !== ORIGIN) {
        tracker.problems.push(`foreign: ${url}`);
      }
    });
    // A saved blob: download (the template, Slice B1b) may end its page request as aborted.
    page.on('requestfailed', (req) => {
      if (!req.url().startsWith('blob:')) tracker.problems.push(`failed: ${req.url()}`);
    });
    page.on('response', (res) => {
      if (res.status() >= 400 && !tracker.allowedStatuses.includes(res.status())) {
        tracker.problems.push(`HTTP ${res.status()}: ${res.url()}`);
      }
    });

    // Slice B1b defaults: the pre-gate grants iam:shop_config and the history is empty. A test
    // overrides any of them by routing the same URL again (the latest route wins).
    await stubAccess(page, ['iam:shop_config']);
    await stubHistory(page, () => ({ status: 200, json: historyEnvelope([]) }));

    await page.route(`${ORIGIN}/`, (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>SCR-IMPORT-01</title><style>${css}</style></head><body><main id="root"></main></body></html>`,
      })
    );
  });

  test.afterEach(async ({ page }) => {
    expect(trackers.get(page)?.problems).toEqual([]);
  });
}

export async function remountScreen(page: Page): Promise<void> {
  await page.evaluate(() =>
    (window as unknown as { __remountImports: () => void }).__remountImports()
  );
}

export const HISTORY_URL = /\/api\/v1\/imports\?template_type=branches&limit=20&offset=0$/;
export const TEMPLATE_URL = `${API_PREFIX}/templates/branches?format=csv`;
export type Fulfill = { status: number; json?: unknown; body?: string; contentType?: string };

export const historyEnvelope = (items: ImportSummary[], correlationId = 'corr-list') => ({
  success: true,
  data: items,
  meta: { correlation_id: correlationId, total: items.length },
});

/** GET /me and /roles for a system STAFF role holding `permissions`. */
export async function stubAccess(page: Page, permissions: string[]): Promise<void> {
  await page.route(`${ORIGIN}/api/v1/me`, (route) =>
    route.fulfill({
      json: { data: { role: 'STAFF', custom_role_id: null }, meta: { correlation_id: 'corr-me' } },
    })
  );
  await page.route(`${ORIGIN}/api/v1/roles`, (route) =>
    route.fulfill({
      json: {
        data: {
          roles: [
            {
              id: 'role-staff',
              code: 'STAFF',
              is_system: true,
              permissions: permissions.map((code) => ({ code })),
            },
          ],
        },
        meta: { correlation_id: 'corr-roles' },
      },
    })
  );
}

/** Routes GET /imports (history) to `answer`, recording each request's bearer token. */
export async function stubHistory(
  page: Page,
  answer: (call: number) => Fulfill | Promise<Fulfill>
): Promise<string[]> {
  const tokens: string[] = [];
  await page.route(HISTORY_URL, async (route) => {
    tokens.push(route.request().headers().authorization ?? '');
    await route.fulfill(await answer(tokens.length));
  });
  return tokens;
}
