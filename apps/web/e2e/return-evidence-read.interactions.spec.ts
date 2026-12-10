import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import {
  ATTACHMENT_ID,
  ORIGIN,
  PNG,
  SERVER_TEXT,
  SHA,
  failure,
  grant,
  reply,
} from './return-evidence-fixtures';

// FEAT-COM-06 Slice B2a (browse, metadata read, authenticated binary download, states, session/request safety).
// Stubbed transport only; storage, scope, SHA-256 and audit persistence are covered by A3 API tests.
const ATTACHMENTS_PATH = '/api/v1/attachments';
const ATTACHMENT_ID_2 = '8f1d0a52-3b9e-4c11-9a0e-2f5b8c6d4e11';
const ATTACHMENT_ID_3 = '9f1d0a52-3b9e-4c11-9a0e-2f5b8c6d4e12';
const STORAGE_KEY_SECRET = 'merchants/m-1/attachments/7f1d0a52/internal-private-key.png';
const RAW_STORAGE_URL = 'https://s3.internal.example/private-bucket/object.png';

const PNG_2 = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('IHDR-second-return-evidence'),
]);
const SHA_2 = createHash('sha256').update(PNG_2).digest('hex');

function makeAttachment(over: Record<string, unknown> = {}) {
  return {
    id: ATTACHMENT_ID,
    merchant_id: 'm-1',
    file_name: 'hộp rách (1).png',
    file_size: PNG.length,
    mime_type: 'image/png',
    checksum_sha256: SHA,
    storage_key: STORAGE_KEY_SECRET,
    entity_type: 'RETURN',
    entity_id: 'GHN123456',
    branch_id: 'b-1',
    warehouse_id: 'w-1',
    uploaded_by: 'u-1',
    status: 'ACTIVE',
    retention_days: 90,
    expires_at: '2027-03-03T10:00:00.000Z',
    metadata: { scan_status: 'HEURISTIC_PASSED' },
    created_at: '2026-12-03T10:00:00.000Z',
    updated_at: '2026-12-03T10:00:00.000Z',
    ...over,
  };
}

function listResponse(
  items: Record<string, unknown>[],
  meta: { total: number; page: number; page_size?: number; correlation_id?: string }
) {
  return {
    success: true,
    data: items,
    meta: {
      correlation_id: meta.correlation_id ?? 'corr-list-ok',
      total: meta.total,
      page: meta.page,
      page_size: meta.page_size ?? 20,
    },
  };
}

function singleResponse(item: Record<string, unknown>, correlationId = 'corr-detail-ok') {
  return {
    success: true,
    data: item,
    meta: { correlation_id: correlationId },
  };
}

interface ReadStub {
  access: (route: Route, path: string) => Promise<void>;
  list: (route: Route, url: URL, headers: Record<string, string>) => Promise<void>;
  detail: (route: Route, id: string, headers: Record<string, string>) => Promise<void>;
  download: (route: Route, id: string, headers: Record<string, string>) => Promise<void>;
  listRequests: Array<{ url: string; auth: string }>;
  detailRequests: Array<{ id: string; auth: string }>;
  downloadRequests: Array<{ id: string; auth: string }>;
}

const readStub: ReadStub = {
  access: grant(['shipment:receive_return']),
  list: (route) => reply(route, 200, listResponse([makeAttachment()], { total: 1, page: 1 })),
  detail: (route) => reply(route, 200, singleResponse(makeAttachment())),
  download: (route) =>
    route.fulfill({
      status: 200,
      contentType: 'image/png',
      headers: {
        'Content-Disposition': `attachment; filename="hop_rach_1.png"; filename*=UTF-8''h%E1%BB%99p%20r%C3%A1ch%20%281%29.png`,
        'X-Checksum-Sha256': SHA,
        'x-correlation-id': 'corr-dl-ok',
      },
      body: PNG,
    }),
  listRequests: [],
  detailRequests: [],
  downloadRequests: [],
};

const problems = new WeakMap<Page, string[]>();
let script = '';
let css = '';

async function signInAs(page: Page, userId = 'u-1', session = 's1') {
  await page.evaluate(
    ({ uid, tag }) => {
      const exp = Math.floor(Date.now() / 1000) + 3600;
      localStorage.setItem('shipde_token', `e30.${btoa(JSON.stringify({ exp }))}.${tag}`);
      localStorage.setItem(
        'shipde_user',
        JSON.stringify({ id: uid, merchant_id: 'm-1', role: 'WAREHOUSE', full_name: 'Kho' })
      );
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm-1', name: 'Shop mẫu' }));
    },
    { uid: userId, tag: session }
  );
}

async function mountFreshSession(page: Page, userId = 'u-1', session = 's2') {
  await signInAs(page, userId, session);
  await page.evaluate(() => (window as unknown as { signInAgain: () => void }).signInAgain());
}

test.beforeAll(async () => {
  const webRoot = resolve(process.cwd());
  const globalsRaw = readFileSync(resolve(webRoot, 'src/app/globals.css'), 'utf8');
  css = `*, *::before, *::after { box-sizing: border-box; }
${globalsRaw.replace(/@import[^;]+;/g, '')}
.hidden { display: none; }
.break-all { word-break: break-all; }
.break-words { overflow-wrap: break-word; }
.flex { display: flex; }
.flex-col { flex-direction: column; }
.flex-wrap { flex-wrap: wrap; }
.min-w-0 { min-width: 0; }
.w-full { width: 100%; }
@media (min-width: 768px) {
  .md\\:block { display: block; }
  .md\\:hidden { display: none; }
}`;
  const cacheDir = resolve(webRoot, 'node_modules', '.cache');
  mkdirSync(cacheDir, { recursive: true });
  const entry = resolve(cacheDir, `return-evidence-read-entry-${process.pid}-${Date.now()}.tsx`);
  writeFileSync(
    entry,
    `import React from 'react';
import { createRoot } from 'react-dom/client';
import { ReturnEvidencePanel } from '../../src/features/return-evidence/ReturnEvidencePanel';
import { ReturnEvidenceListPanel } from '../../src/features/return-evidence/ReturnEvidenceListPanel';
import { AuthProvider, useAuth } from '../../src/context/AuthContext';
import AttachmentsSettingsPage from '../../src/app/settings/attachments/page';
const win = window as unknown as Record<string, unknown>;
function SessionProbe() { win.endSession = useAuth().logout; return null; }
function Harness() {
  const { isAuthenticated } = useAuth();
  const [n, setN] = React.useState(0);
  win.remountPanel = () => setN((v) => v + 1);
  if (isAuthenticated && new URLSearchParams(window.location.search).has('attachment-settings')) {
    return <AttachmentsSettingsPage />;
  }
  return isAuthenticated ? (
    <main className="space-y-4 p-4">
      <ReturnEvidencePanel key={'u-' + n} />
      <ReturnEvidenceListPanel key={'r-' + n} />
    </main>
  ) : null;
}
let root: ReturnType<typeof createRoot> | undefined;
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
  const allowedEntries: string[] = [];
  readStub.listRequests = [];
  readStub.detailRequests = [];
  readStub.downloadRequests = [];
  readStub.access = grant(['shipment:receive_return']);
  readStub.list = (route) =>
    reply(route, 200, listResponse([makeAttachment()], { total: 1, page: 1 }));
  readStub.detail = (route) => reply(route, 200, singleResponse(makeAttachment()));
  readStub.download = (route) =>
    route.fulfill({
      status: 200,
      contentType: 'image/png',
      headers: {
        'Content-Disposition': `attachment; filename="hop_rach_1.png"; filename*=UTF-8''h%E1%BB%99p%20r%C3%A1ch%20%281%29.png`,
        'X-Checksum-Sha256': SHA,
        'x-correlation-id': 'corr-dl-ok',
      },
      body: PNG,
    });

  // Expose helper to allow expected 4xx/5xx responses per test.
  (page as unknown as { __allowed: string[] }).__allowed = allowedEntries;

  page.on('pageerror', (error) => seen.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      seen.push(`console.error: ${message.text()}`);
    }
  });
  page.on('request', (request) => {
    const reqUrl = request.url();
    if (!reqUrl.startsWith('blob:') && new URL(reqUrl).origin !== ORIGIN) {
      seen.push(`unexpected: ${reqUrl}`);
    }
  });
  page.on('response', (response) => {
    const { pathname } = new URL(response.url());
    const ok = allowedEntries.includes(`${response.status()} ${pathname}`);
    if (response.status() >= 400 && !ok) seen.push(`HTTP ${response.status()}: ${pathname}`);
  });

  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SCR-RET-01</title><style>${css}</style></head><body><div id="root"></div></body></html>`,
    })
  );

  await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const headers = request.headers();
    if (path === '/api/v1/me' || path === '/api/v1/roles') {
      return readStub.access(route, path);
    }
    if (path === ATTACHMENTS_PATH && request.method() === 'GET') {
      readStub.listRequests.push({ url: request.url(), auth: headers.authorization ?? '' });
      return readStub.list(route, url, headers);
    }
    const downloadMatch = /^\/api\/v1\/attachments\/([^/]+)\/download$/.exec(path);
    if (downloadMatch && request.method() === 'GET') {
      const id = decodeURIComponent(downloadMatch[1]);
      readStub.downloadRequests.push({ id, auth: headers.authorization ?? '' });
      return readStub.download(route, id, headers);
    }
    const detailMatch = /^\/api\/v1\/attachments\/([^/]+)$/.exec(path);
    if (detailMatch && request.method() === 'GET') {
      const id = decodeURIComponent(detailMatch[1]);
      readStub.detailRequests.push({ id, auth: headers.authorization ?? '' });
      return readStub.detail(route, id, headers);
    }
    seen.push(`no fixture: ${request.method()} ${path}`);
    return reply(route, 404, {});
  });

  await page.goto(`${ORIGIN}/`);
  await signInAs(page);
  // Spy on blob URL creation, anchor download attributes, and revocation to prove cleanup.
  await page.evaluate(() => {
    const log = {
      created: [] as string[],
      revoked: [] as string[],
      downloads: [] as Array<{ href: string; download: string }>,
    };
    (window as unknown as Record<string, unknown>).__blobLog = log;
    const origCreate = URL.createObjectURL.bind(URL);
    const origRevoke = URL.revokeObjectURL.bind(URL);
    URL.createObjectURL = (blob: Blob | MediaSource) => {
      const url = origCreate(blob);
      log.created.push(url);
      return url;
    };
    URL.revokeObjectURL = (url: string) => {
      log.revoked.push(url);
      origRevoke(url);
    };
    const origClick = HTMLAnchorElement.prototype.click;
    HTMLAnchorElement.prototype.click = function () {
      if (this.hasAttribute('download')) {
        log.downloads.push({ href: this.href, download: this.download });
        return;
      }
      return origClick.call(this);
    };
  });
  await page.addScriptTag({ content: script });
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
  await expect(page.getByText(STORAGE_KEY_SECRET)).toHaveCount(0);
  await expect(page.getByText(RAW_STORAGE_URL)).toHaveCount(0);
});

function allowHttp(page: Page, ...entries: string[]) {
  (page as unknown as { __allowed: string[] }).__allowed.push(...entries);
}

test('browses paginated RETURN list, filters by return ref, inspects metadata via keyboard, and passes axe at desktop and mobile', async ({
  page,
}) => {
  const row1 = makeAttachment();
  const row2 = makeAttachment({
    id: ATTACHMENT_ID_2,
    file_name: 'thung-mop-trang-2.png',
    file_size: PNG_2.length,
    checksum_sha256: SHA_2,
    entity_id: '33333333-3333-4333-8333-333333333333',
    metadata: { scan_status: 'PENDING' },
    created_at: '2026-12-04T15:30:00.000Z',
  });
  readStub.list = (route, url) => {
    const p = Number(url.searchParams.get('page') || '1');
    const entityId = url.searchParams.get('entity_id');
    if (entityId === '33333333-3333-4333-8333-333333333333') {
      return reply(
        route,
        200,
        listResponse([row2], { total: 1, page: 1, correlation_id: 'corr-filtered' })
      );
    }
    if (p === 2) {
      return reply(
        route,
        200,
        listResponse([row2], { total: 21, page: 2, correlation_id: 'corr-page-2' })
      );
    }
    return reply(
      route,
      200,
      listResponse([row1], { total: 21, page: 1, correlation_id: 'corr-page-1' })
    );
  };
  readStub.detail = (route, id) =>
    reply(
      route,
      200,
      singleResponse(id === ATTACHMENT_ID_2 ? row2 : row1, `corr-meta-${id.slice(0, 4)}`)
    );

  // Trigger reload so custom multi-page stub is used.
  await expect(page.getByTestId('evidence-read-panel')).toBeVisible();
  await page.getByTestId('evidence-refresh').click();
  await expect(page.getByTestId('evidence-list-summary')).toContainText('1 / 21');
  await expect(page.getByTestId('evidence-list-summary')).toContainText('Trang 1 / 2');
  await expect(page.getByTestId('evidence-panel')).toBeVisible();

  // Verify exact documented query: explicit entity_type=RETURN, no merchant_id.
  const firstUrl = new URL(readStub.listRequests[readStub.listRequests.length - 1].url);
  expect(firstUrl.searchParams.get('entity_type')).toBe('RETURN');
  expect(firstUrl.searchParams.get('entity_id')).toBeNull();
  expect(firstUrl.searchParams.get('merchant_id')).toBeNull();
  expect(firstUrl.searchParams.get('page')).toBe('1');
  expect(firstUrl.searchParams.get('page_size')).toBe('20');
  expect(readStub.listRequests[readStub.listRequests.length - 1].auth).toMatch(/^Bearer /);

  // Keyboard navigation to inspect metadata on row 1.
  const inspectBtn = page.getByRole('button', { name: 'Xem chi tiết hộp rách (1).png' });
  await inspectBtn.focus();
  await page.keyboard.press('Enter');
  const detail = page.getByTestId('evidence-detail');
  await expect(detail).toBeVisible();
  await expect(detail).toContainText(SHA);
  await expect(detail).toContainText(ATTACHMENT_ID);
  await expect(detail).toContainText('90 ngày');
  await expect(detail).toContainText('corr-meta-7f1d');

  // Verify no public/raw storage URLs or direct download links exist in the panel.
  const anchorCount = await page.getByTestId('evidence-read-panel').locator('a').count();
  expect(anchorCount).toBe(0);

  // Run axe-core WCAG 2.1 AA check with detail panel open.
  const desktopAxe = await new AxeBuilder({ page })
    .include('[data-testid="evidence-read-panel"]')
    .analyze();
  expect(desktopAxe.violations).toEqual([]);

  // Paginate to page 2.
  await page.getByTestId('evidence-next-page').click();
  await expect(page.getByTestId('evidence-list-summary')).toContainText('Trang 2 / 2');
  await expect(page.getByTestId('evidence-table')).toContainText('thung-mop-trang-2.png');
  await expect(page.getByTestId('evidence-table')).toContainText('Chưa xác nhận an toàn');
  await expect(page.getByTestId('evidence-detail')).toHaveCount(0);

  // Event audit 08/12: an invalid filter is marked on the field, focused and not sent.
  const sentBefore = readStub.listRequests.length;
  const filter = page.getByTestId('evidence-filter-input');
  await filter.fill('x'.repeat(256));
  await page.getByTestId('evidence-filter-submit').click();
  await expect(page.getByTestId('evidence-filter-error')).toBeVisible();
  await expect(filter).toHaveAttribute('aria-invalid', 'true');
  await expect(filter).toBeFocused();
  expect(readStub.listRequests.length).toBe(sentBefore);

  // Filter by return UUID.
  await page.getByTestId('evidence-filter-input').fill('  33333333-3333-4333-8333-333333333333  ');
  await page.getByTestId('evidence-filter-submit').click();
  await expect(page.getByTestId('evidence-list-summary')).toContainText('1 / 1');
  const filteredUrl = new URL(readStub.listRequests[readStub.listRequests.length - 1].url);
  expect(filteredUrl.searchParams.get('entity_type')).toBe('RETURN');
  expect(filteredUrl.searchParams.get('entity_id')).toBe('33333333-3333-4333-8333-333333333333');
  expect(filteredUrl.searchParams.get('page')).toBe('1');

  // Mobile stacking & axe check at 390x844 with zero horizontal overflow.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('evidence-mobile-list')).toBeVisible();
  const overflowX = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflowX).toBeLessThanOrEqual(0);
  const mobileAxe = await new AxeBuilder({ page })
    .include('[data-testid="evidence-read-panel"]')
    .analyze();
  expect(mobileAxe.violations).toEqual([]);
});

test('authenticated binary download sanitizes filename, cleans up blob URL, and blocks denied, uncleared, failed, and JSON-as-200 replies', async ({
  page,
}) => {
  allowHttp(
    page,
    `403 /api/v1/attachments/${ATTACHMENT_ID}/download`,
    `409 /api/v1/attachments/${ATTACHMENT_ID}/download`,
    `500 /api/v1/attachments/${ATTACHMENT_ID}/download`,
    `503 /api/v1/attachments/${ATTACHMENT_ID}/download`,
    `404 /api/v1/attachments/${ATTACHMENT_ID}/download`,
    `403 /api/v1/attachments/${ATTACHMENT_ID}`
  );
  await expect(page.getByTestId('evidence-table')).toBeVisible();

  // 1. Successful authenticated binary download via keyboard.
  const dlBtn = page.getByRole('button', { name: 'Tải xuống hộp rách (1).png' });
  await dlBtn.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('evidence-download-done')).toContainText('hộp rách (1).png');
  await expect(page.getByTestId('evidence-download-done')).toContainText('nhật ký truy cập');
  await expect(page.getByTestId('evidence-download-done')).toContainText('corr-dl-ok');
  expect(readStub.downloadRequests[0].auth).toMatch(/^Bearer /);

  const blobAfterOk = await page.evaluate(
    () =>
      (
        window as unknown as {
          __blobLog: {
            created: string[];
            revoked: string[];
            downloads: Array<{ href: string; download: string }>;
          };
        }
      ).__blobLog
  );
  expect(blobAfterOk.created).toHaveLength(1);
  expect(blobAfterOk.downloads).toEqual([
    { href: blobAfterOk.created[0], download: 'hộp rách (1).png' },
  ]);
  await expect
    .poll(() =>
      page.evaluate(
        () => (window as unknown as { __blobLog: { revoked: string[] } }).__blobLog.revoked.length
      )
    )
    .toBe(1);

  // 2. Denied (403 SCOPE_FORBIDDEN), uncleared (409 ATTACHMENT_NOT_CLEARED), failed (500/503/404), and HTTP 200 JSON error.
  const negativeCases: Array<{
    setup: () => void;
    expectedText: RegExp;
    expectedCorr: string;
  }> = [
    {
      setup: () => {
        readStub.download = (route) => reply(route, 403, failure('SCOPE_FORBIDDEN'));
      },
      expectedText: /ngoài phạm vi.*\(403\)/,
      expectedCorr: 'corr-SCOPE_FORBIDDEN',
    },
    {
      setup: () => {
        readStub.download = (route) => reply(route, 409, failure('ATTACHMENT_NOT_CLEARED'));
      },
      expectedText: /chưa đạt kiểm tra an toàn.*\(409\)/,
      expectedCorr: 'corr-ATTACHMENT_NOT_CLEARED',
    },
    {
      setup: () => {
        readStub.download = (route) => reply(route, 500, failure('ATTACHMENT_INTEGRITY_FAILED'));
      },
      expectedText: /SHA-256/,
      expectedCorr: 'corr-ATTACHMENT_INTEGRITY_FAILED',
    },
    {
      setup: () => {
        readStub.download = (route) => reply(route, 503, failure('STORAGE_UNAVAILABLE', true));
      },
      expectedText: /Kho lưu trữ tạm thời.*\(503\)/,
      expectedCorr: 'corr-STORAGE_UNAVAILABLE',
    },
    {
      setup: () => {
        readStub.download = (route) => reply(route, 404, failure('ATTACHMENT_NOT_FOUND'));
      },
      expectedText: /Không tìm thấy tệp.*\(404\)/,
      expectedCorr: 'corr-ATTACHMENT_NOT_FOUND',
    },
    {
      setup: () => {
        readStub.download = (route) =>
          reply(route, 200, {
            error: { code: 'STORAGE_UNAVAILABLE', message: SERVER_TEXT },
            meta: { correlation_id: 'corr-json-as-200' },
          });
      },
      expectedText: /dữ liệu lỗi thay vì tệp nhị phân/,
      expectedCorr: 'corr-json-as-200',
    },
  ];

  for (const item of negativeCases) {
    item.setup();
    await dlBtn.click();
    await expect(page.getByTestId('evidence-download-error')).toContainText(item.expectedText);
    await expect(page.getByTestId('evidence-download-error')).toContainText(item.expectedCorr);
    await expect(page.getByTestId('evidence-download-done')).toHaveCount(0);
  }

  // Zero additional blobs created across all 6 negative/JSON-error cases.
  const createdTotal = await page.evaluate(
    () => (window as unknown as { __blobLog: { created: string[] } }).__blobLog.created.length
  );
  expect(createdTotal).toBe(1);

  // Metadata 403 SCOPE_FORBIDDEN shows denied alert without server text.
  readStub.detail = (route) => reply(route, 403, failure('SCOPE_FORBIDDEN'));
  await page.getByRole('button', { name: 'Xem chi tiết hộp rách (1).png' }).click();
  await expect(page.getByTestId('evidence-detail-error')).toContainText(/ngoài phạm vi.*\(403\)/);
  await expect(page.getByTestId('evidence-detail-error')).toContainText('corr-SCOPE_FORBIDDEN');
});

test('aborts stale requests on filter or session change so old data, blobs, or 401 never leak into the next view or session', async ({
  page,
}) => {
  await expect(page.getByTestId('evidence-table')).toBeVisible();

  // Hold a download in flight, then change filter -> download must abort and never save a blob.
  let releaseDownload!: (respond: (route: Route) => Promise<void>) => void;
  const heldDownload = new Promise<(route: Route) => Promise<void>>((done) => {
    releaseDownload = done;
  });
  readStub.download = async (route) => (await heldDownload)(route);

  const abortedDl = page.waitForEvent('requestfailed', (r) => r.url().endsWith('/download'));
  await page.getByRole('button', { name: 'Tải xuống hộp rách (1).png' }).click();
  await expect.poll(() => readStub.downloadRequests.length).toBe(1);

  readStub.list = (route) =>
    reply(route, 200, listResponse([], { total: 0, page: 1, correlation_id: 'corr-empty-filter' }));
  await page.getByTestId('evidence-filter-input').fill('GHN-NONE');
  await page.getByTestId('evidence-filter-submit').click();
  await abortedDl;
  releaseDownload((route) =>
    route
      .fulfill({
        status: 200,
        contentType: 'image/png',
        headers: { 'X-Checksum-Sha256': SHA },
        body: PNG,
      })
      .catch(() => undefined)
  );
  await expect(page.getByTestId('evidence-list-empty')).toContainText(
    'Không có bằng chứng nào khớp mã hồ sơ đã nhập'
  );
  await expect(page.getByTestId('evidence-download-done')).toHaveCount(0);
  const blobsAfterFilterAbort = await page.evaluate(
    () => (window as unknown as { __blobLog: { created: string[] } }).__blobLog.created.length
  );
  expect(blobsAfterFilterAbort).toBe(0);

  // Hold a list request for user u-1, end session and sign in as u-2 -> u-1's late 401 must not sign out u-2.
  let releaseList!: (respond: (route: Route) => Promise<void>) => void;
  const heldList = new Promise<(route: Route) => Promise<void>>((done) => {
    releaseList = done;
  });
  readStub.list = async (route) => (await heldList)(route);
  const abortedList = page.waitForEvent('requestfailed', (r) =>
    r.url().includes('/api/v1/attachments?')
  );
  await page.getByTestId('evidence-refresh').click();
  await page.evaluate(() => (window as unknown as { endSession: () => void }).endSession());
  await abortedList;
  await expect(page.getByTestId('evidence-read-panel')).toHaveCount(0);

  // Switch stub to user u-2's own attachment before signing in as u-2.
  readStub.list = (route) =>
    reply(
      route,
      200,
      listResponse(
        [makeAttachment({ id: ATTACHMENT_ID_3, file_name: 'u2-only.png', entity_id: 'GHTK999' })],
        { total: 1, page: 1, correlation_id: 'corr-u2' }
      )
    );
  await mountFreshSession(page, 'u-2', 'session-u2');
  releaseList((route) => reply(route, 401, failure('SESSION_INVALID')).catch(() => undefined));

  await expect(page.getByTestId('evidence-table')).toContainText('u2-only.png');
  await expect(page.getByTestId('evidence-table')).not.toContainText('hộp rách (1).png');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toMatch(/\.session-u2$/);
});

test('separates empty, permission (403), error (503), and unauthenticated (401) states with recovery', async ({
  page,
}) => {
  allowHttp(page, `403 ${ATTACHMENTS_PATH}`, `503 ${ATTACHMENTS_PATH}`, `401 ${ATTACHMENTS_PATH}`);
  await expect(page.getByTestId('evidence-table')).toBeVisible();

  // 1. Unfiltered empty state.
  readStub.list = (route) =>
    reply(route, 200, listResponse([], { total: 0, page: 1, correlation_id: 'corr-empty' }));
  await page.getByTestId('evidence-refresh').click();
  await expect(page.getByTestId('evidence-list-empty')).toContainText(
    'Chưa có bằng chứng hàng hoàn nào trong phạm vi của bạn'
  );

  // 2. Permission denied (403) from list API.
  readStub.list = (route) => reply(route, 403, failure('FORBIDDEN'));
  await page.getByTestId('evidence-refresh').click();
  await expect(page.getByTestId('state-forbidden')).toContainText('corr-FORBIDDEN');

  // 3. Server error (503) with retry recovery.
  readStub.list = (route) => reply(route, 503, failure('SERVICE_UNAVAILABLE', true));
  await page.getByTestId('evidence-refresh').click();
  await expect(page.getByTestId('state-error')).toContainText('corr-SERVICE_UNAVAILABLE');
  readStub.list = (route) =>
    reply(route, 200, listResponse([makeAttachment()], { total: 1, page: 1 }));
  await page.getByRole('button', { name: 'Thử lại' }).click();
  await expect(page.getByTestId('evidence-table')).toContainText('hộp rách (1).png');

  // 4. Missing capability from /me + /roles replaces panel with forbidden state.
  readStub.access = grant(['order:view']);
  await page.evaluate(() => (window as unknown as { remountPanel: () => void }).remountPanel());
  await expect(page.getByTestId('state-forbidden').first()).toBeVisible();
  await expect(page.getByTestId('evidence-read-panel')).toHaveCount(0);

  // 5. Restore capability, then 401 from list signs out cleanly.
  readStub.access = grant(['iam:shop_config']);
  readStub.list = (route) => reply(route, 401, failure('SESSION_INVALID'));
  await page.evaluate(() => (window as unknown as { remountPanel: () => void }).remountPanel());
  await expect.poll(() => page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  await expect(page.getByTestId('evidence-read-panel')).toHaveCount(0);
});

test('attachment settings uses the scoped return evidence workspace', async ({ page }) => {
  await page.evaluate(() => {
    window.history.replaceState(null, '', '/?attachment-settings');
    (window as unknown as { signInAgain: () => void }).signInAgain();
  });
  await expect(page.getByRole('heading', { level: 1, name: 'Tệp đính kèm' })).toBeVisible();
  await expect(page.getByRole('cell', { name: 'hộp rách (1).png', exact: true })).toBeVisible();
  expect(readStub.listRequests.at(-1)?.url).toContain('entity_type=RETURN');
});

test('AC-COM-06-47 gates quarantine separately, confirms one file and retains scoped delete after refresh', async ({
  page,
}) => {
  const quarantine = page.getByRole('button', { name: /^Cách ly tệp / });
  const remove = page.getByRole('button', { name: /^Xóa tệp / });
  await expect(remove).toBeEnabled();
  await expect(quarantine).toHaveCount(0);
  let item = makeAttachment();
  readStub.access = grant(['iam:shop_config']);
  readStub.list = (route) => reply(route, 200, listResponse([item], { total: 1, page: 1 }));
  readStub.detail = (route) => reply(route, 200, singleResponse(item));
  await mountFreshSession(page);
  let calls = 0;
  let finish!: () => void;
  const held = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route(
    ORIGIN + ATTACHMENTS_PATH + '/' + ATTACHMENT_ID + '/quarantine',
    async (route) => {
      calls++;
      expect(route.request().method()).toBe('POST');
      expect(route.request().postDataJSON()).toEqual({ confirm: true });
      expect(route.request().headers().authorization).toMatch(/\.s2$/);
      await held;
      item = makeAttachment({ metadata: { scan_status: 'QUARANTINED', scan_clearance: false } });
      await reply(route, 200, singleResponse(item));
    }
  );
  await quarantine.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Cách ly tệp bằng chứng hàng hoàn' });
  await expect(dialog).toContainText(item.file_name);
  await expect(dialog).toContainText(item.entity_id);
  expect(
    (await new AxeBuilder({ page }).include('dialog[open], [role="dialog"]').analyze()).violations
  ).toEqual([]);
  await page.keyboard.press('Escape');
  await expect(quarantine).toBeFocused();
  expect(calls).toBe(0);
  await quarantine.click();
  await dialog.getByRole('button', { name: 'Xác nhận cách ly' }).click();
  await expect(dialog.getByRole('button', { name: 'Đang cách ly…' })).toBeDisabled();
  expect(calls).toBe(1);
  finish();
  await expect(page.getByRole('status').filter({ hasText: 'Đã cách ly tệp' })).toBeFocused();
  await expect(page.getByRole('button', { name: /^Tải xuống / })).toHaveCount(0);
  await expect(quarantine).toHaveCount(0);
  await expect(remove).toBeEnabled();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: /^Xem chi tiết / }).click();
  await expect(page.getByTestId('evidence-detail')).toContainText('Đã cách ly');
  await expect(page.getByTestId('evidence-detail-download')).toHaveCount(0);
  await expect(page.getByTestId('evidence-detail-delete')).toBeEnabled();
  expect(
    (await new AxeBuilder({ page }).include('[data-testid="evidence-read-panel"]').analyze())
      .violations
  ).toEqual([]);
  expect(calls).toBe(1);
});

test('uncertain quarantine reads fresh metadata without replay and an old confirmation cannot cross sessions', async ({
  page,
}) => {
  readStub.access = grant(['iam:shop_config']);
  await mountFreshSession(page);
  const action = page.getByRole('button', { name: /^Cách ly tệp / });
  const confirm = page.getByRole('button', { name: 'Xác nhận cách ly' });
  let calls = 0;
  await page.route(ORIGIN + ATTACHMENTS_PATH + '/' + ATTACHMENT_ID + '/quarantine', (route) => {
    calls++;
    return route.abort();
  });
  await action.click();
  const reads = readStub.listRequests.length;
  await confirm.click();
  await expect(page.getByRole('alert')).toContainText('Chưa xác định được kết quả cách ly');
  await expect.poll(() => readStub.listRequests.length).toBeGreaterThan(reads);
  await action.click();
  await signInAs(page, 'u-2', 'changed');
  await confirm.click();
  await mountFreshSession(page, 'u-2', 'changed');
  await expect(action).toBeEnabled();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(calls).toBe(1);
});

test('quarantine permission revocation removes its action and keeps return deletion available', async ({
  page,
}) => {
  readStub.access = grant(['iam:shop_config']);
  await mountFreshSession(page);
  const path = ATTACHMENTS_PATH + '/' + ATTACHMENT_ID + '/quarantine';
  allowHttp(page, '403 ' + path);
  await page.route(ORIGIN + path, (route) => reply(route, 403, failure('FORBIDDEN')));
  const action = page.getByRole('button', { name: /^Cách ly tệp / });
  await action.click();
  await page.getByRole('button', { name: 'Xác nhận cách ly' }).click();
  await expect(page.getByRole('alert')).toContainText('(403)');
  await expect(page.getByRole('button', { name: /^Xóa tệp / })).toBeEnabled();
  await expect(action).toHaveCount(0);
});
