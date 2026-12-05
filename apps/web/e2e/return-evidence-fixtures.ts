import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';

// FEAT-COM-06 B1 shared harness. Stubbed transport only: these tests prove how the returns screen uses the
// return-evidence upload contract. Storage, scope and idempotency are covered by the API tests.
// localhost is a secure context, so Web Crypto computes the checksum as in production.
export const ORIGIN = 'http://localhost:47306';
export const UPLOAD = '/api/v1/attachments/upload';
export const SERVER_TEXT = 'SERVER-ONLY-TEXT';
export const PNG = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('IHDR-fixture-bytes'),
]);
export const SHA = createHash('sha256').update(PNG).digest('hex');
export const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
  Buffer.from('JFIF\0', 'latin1'),
  Buffer.from([0xff, 0xd9]),
]);
export const JPEG_SHA = createHash('sha256').update(JPEG).digest('hex');
export function makeWebp(chunk = 'VP8L', payload = Buffer.from([0x2f, 0, 0, 0, 0])) {
  const rest = Buffer.concat([Buffer.from(`WEBP${chunk}`, 'latin1'), Buffer.alloc(4), payload]);
  const size = Buffer.alloc(4);
  size.writeUInt32LE(rest.length);
  return Buffer.concat([Buffer.from('RIFF', 'latin1'), size, rest]);
}
export const WEBP = makeWebp('VP8L');
export const WEBP_SHA = createHash('sha256').update(WEBP).digest('hex');
export const ATTACHMENT_ID = '7f1d0a52-3b9e-4c11-9a0e-2f5b8c6d4e10';

const attachment = (over: Record<string, unknown> = {}) => ({
  id: ATTACHMENT_ID,
  merchant_id: 'm-1',
  file_name: 'hop-rach.png',
  file_size: PNG.length,
  mime_type: 'image/png',
  checksum_sha256: SHA,
  storage_key: 'merchants/m-1/attachments/x/y.png',
  entity_type: 'RETURN',
  entity_id: 'GHN123456',
  branch_id: null,
  warehouse_id: 'w-1',
  uploaded_by: 'u-1',
  status: 'ACTIVE',
  retention_days: 90,
  expires_at: '2027-03-03T10:00:00.000Z',
  metadata: { scan_status: 'HEURISTIC_PASSED' },
  created_at: '2026-12-03T10:00:00.000Z',
  updated_at: '2026-12-03T10:00:00.000Z',
  ...over,
});
export const created = (over: Record<string, unknown> = {}, top: Record<string, unknown> = {}) => ({
  success: true,
  data: attachment(over),
  meta: { correlation_id: 'corr-ok-1' },
  ...top,
});
export const failure = (code: string, retryable = false) => ({
  error: { code, message: SERVER_TEXT, retryable },
  meta: { correlation_id: `corr-${code}` },
});

export type Sent = { key: string; body: Record<string, unknown> };
const problems = new WeakMap<Page, string[]>();
export const allowed = new WeakMap<Page, string[]>();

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
const roles = (codes: string[]) => ({
  data: {
    roles: [
      {
        id: 'r-wh',
        code: 'WAREHOUSE',
        is_system: true,
        permissions: codes.map((code) => ({ code })),
      },
    ],
  },
});
export const grant = (codes: string[]) => (route: Route, path: string) =>
  path === '/api/v1/me'
    ? reply(route, 200, { data: { role: 'WAREHOUSE', custom_role_id: null } })
    : reply(route, 200, roles(codes));
export const stub = {
  upload: (route: Route): Promise<void> => reply(route, 201, created()),
  access: (route: Route, path: string): Promise<void> =>
    grant(['shipment:receive_return'])(route, path),
  sent: [] as Sent[],
  accessCalls: 0,
};
/** Stores a session; `session` makes the token differ, as a real sign-in would. */
export const signIn = (page: Page, session = 'x') =>
  page.evaluate((tag) => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    localStorage.setItem('shipde_token', `e30.${btoa(JSON.stringify({ exp }))}.${tag}`);
    localStorage.setItem(
      'shipde_user',
      JSON.stringify({ id: 'u-1', merchant_id: 'm-1', role: 'WAREHOUSE', full_name: 'Kho' })
    );
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm-1', name: 'Shop mẫu' }));
  }, session);
type Harness = { remountPanel(): void; signInAgain(): void; showPanel(shown: boolean): void };
export const remount = (page: Page) =>
  page.evaluate(() => (window as unknown as Harness).remountPanel());
/** Leaves or returns to the returns view, as the console's tabs do. */
export const showPanel = (page: Page, shown: boolean) =>
  page.evaluate((value) => (window as unknown as Harness).showPanel(value), shown);
export const signInAgain = async (page: Page, session = 'x') => {
  await signIn(page, session);
  await page.evaluate(() => (window as unknown as Harness).signInAgain());
};

export const allow = (page: Page, ...entries: string[]) => allowed.get(page)!.push(...entries);
export const hold = () => {
  let release!: (respond: (route: Route) => Promise<void>) => void;
  const answer = new Promise<(route: Route) => Promise<void>>((done) => (release = done));
  stub.upload = async (route) => (await answer)(route);
  return (respond: (route: Route) => Promise<void>) => release(respond);
};
export async function fill(
  page: Page,
  ref = '  GHN123456  ',
  name = 'hop-rach.png',
  bytes: Buffer = PNG,
  mimeType = 'image/png'
) {
  await page.getByTestId('evidence-ref').fill(ref);
  await page.getByTestId('evidence-file').setInputFiles({ name, mimeType, buffer: bytes });
}
export const submit = (page: Page) => page.getByTestId('evidence-submit').click();

let script: string;
/** Registers the stubbed page, transport and problem checks for the calling spec file. */
export function installHarness() {
  test.beforeAll(async () => {
    const webRoot = resolve(process.cwd());
    const cacheDir = resolve(webRoot, 'node_modules', '.cache');
    mkdirSync(cacheDir, { recursive: true });
    const entry = resolve(cacheDir, `return-evidence-entry-${process.pid}-${Date.now()}.tsx`);
    writeFileSync(
      entry,
      `import React from 'react';
import { createRoot } from 'react-dom/client';
import { ReturnEvidencePanel } from '../../src/features/return-evidence/ReturnEvidencePanel';
import { AuthProvider, useAuth } from '../../src/context/AuthContext';
const win = window as unknown as Record<string, unknown>;
function SessionProbe() { win.endSession = useAuth().logout; return null; }
// Same gate as the console route (page.tsx): signed out, the panel is not mounted at all.
function Harness() {
  const { isAuthenticated } = useAuth();
  const [n, setN] = React.useState(0);
  const [shown, setShown] = React.useState((win.panelShown as boolean | undefined) ?? true);
  win.remountPanel = () => setN((v) => v + 1);
  win.showPanel = (value: boolean) => setShown((win.panelShown = value));
  return isAuthenticated && shown ? <ReturnEvidencePanel key={n} /> : null;
}
let root: ReturnType<typeof createRoot> | undefined;
// A fresh AuthProvider reads the stored session: used to sign in again after a sign-out.
win.signInAgain = () => {
  root?.unmount();
  root = createRoot(document.getElementById('root')!);
  root.render(<AuthProvider><SessionProbe /><Harness /></AuthProvider>);
};
(win.signInAgain as () => void)();`,
      'utf8'
    );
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
  });

  test.beforeEach(async ({ page }) => {
    const seen: string[] = [];
    problems.set(page, seen);
    allowed.set(page, []);
    stub.sent = [];
    stub.accessCalls = 0;
    stub.upload = (route) => reply(route, 201, created());
    stub.access = grant(['shipment:receive_return']);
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
      const { pathname } = new URL(response.url());
      const ok = allowed.get(page)!.includes(`${response.status()} ${pathname}`);
      if (response.status() >= 400 && !ok) seen.push(`HTTP ${response.status()}: ${pathname}`);
    });
    await page.route(`${ORIGIN}/`, (route) =>
      route.fulfill({ contentType: 'text/html', body: '<div id="root"></div>' })
    );
    await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (path === UPLOAD) {
        stub.sent.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
        return stub.upload(route);
      }
      if (path === '/api/v1/me' || path === '/api/v1/roles') {
        stub.accessCalls += 1;
        return stub.access(route, path);
      }
      seen.push(`no fixture: ${path}`);
      return reply(route, 404, {});
    });
    await page.goto(`${ORIGIN}/`);
    await signIn(page);
    await page.addScriptTag({ content: script });
  });

  test.afterEach(async ({ page }) => {
    expect(problems.get(page)).toEqual([]);
    await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
  });
}
