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

// FEAT-COM-06 Slice B2b (confirmed single & bulk return-evidence deletion on SCR-RET-01).
// Stubbed transport only; storage removal, fencing, scope and audit persistence are covered by A4b1/A4b2 API tests.
const ATTACHMENTS_PATH = '/api/v1/attachments';
const BULK_DELETE_PATH = '/api/v1/attachments/bulk-delete';
const ATTACHMENT_ID_2 = '8f1d0a52-3b9e-4c11-9a0e-2f5b8c6d4e11';
const ATTACHMENT_ID_3 = '9f1d0a52-3b9e-4c11-9a0e-2f5b8c6d4e12';
const ATTACHMENT_ID_4 = 'af1d0a52-3b9e-4c11-9a0e-2f5b8c6d4e13';
const STORAGE_KEY_SECRET = 'merchants/m-1/attachments/7f1d0a52/internal-private-key.png';

const PNG_2 = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('IHDR-second-evidence-bytes'),
]);
const SHA_2 = createHash('sha256').update(PNG_2).digest('hex');

function makeAttachment(over: Record<string, unknown> = {}) {
  return {
    id: ATTACHMENT_ID,
    merchant_id: 'm-1',
    file_name: 'hop-rach-1.png',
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

interface DeleteStub {
  access: (route: Route, path: string) => Promise<void>;
  list: (route: Route, url: URL, headers: Record<string, string>) => Promise<void>;
  singleDelete: (
    route: Route,
    id: string,
    body: unknown,
    headers: Record<string, string>
  ) => Promise<void>;
  bulkDelete: (route: Route, body: unknown, headers: Record<string, string>) => Promise<void>;
  listCalls: number;
  singleCalls: Array<{ id: string; body: unknown; auth: string }>;
  bulkCalls: Array<{ body: unknown; auth: string }>;
}

const deleteStub: DeleteStub = {
  access: grant(['shipment:receive_return']),
  list: (route) => reply(route, 200, listResponse([makeAttachment()], { total: 1, page: 1 })),
  singleDelete: (route, id) =>
    reply(route, 200, {
      success: true,
      data: { id, status: 'DELETED' },
      meta: { correlation_id: 'corr-single-del-ok' },
    }),
  bulkDelete: (route, body) => {
    const ids = (body as { ids?: string[] })?.ids ?? [];
    return reply(route, 200, {
      success: true,
      data: {
        succeeded_ids: ids,
        failed_ids: [],
        results: ids.map((id) => ({ id, status: 'DELETED' })),
      },
      meta: { correlation_id: 'corr-bulk-del-ok' },
    });
  },
  listCalls: 0,
  singleCalls: [],
  bulkCalls: [],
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

function allowHttp(page: Page, ...entries: string[]) {
  (page as unknown as { __allowed: string[] }).__allowed.push(...entries);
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
  const entry = resolve(cacheDir, `return-evidence-delete-entry-${process.pid}-${Date.now()}.tsx`);
  writeFileSync(
    entry,
    `import React from 'react';
import { createRoot } from 'react-dom/client';
import { ReturnEvidencePanel } from '../../src/features/return-evidence/ReturnEvidencePanel';
import { ReturnEvidenceListPanel } from '../../src/features/return-evidence/ReturnEvidenceListPanel';
import { AuthProvider, useAuth } from '../../src/context/AuthContext';
const win = window as unknown as Record<string, unknown>;
function SessionProbe() { win.endSession = useAuth().logout; return null; }
function Harness() {
  const { isAuthenticated } = useAuth();
  const [n, setN] = React.useState(0);
  win.remountPanel = () => setN((v) => v + 1);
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
  (page as unknown as { __allowed: string[] }).__allowed = allowedEntries;

  deleteStub.listCalls = 0;
  deleteStub.singleCalls = [];
  deleteStub.bulkCalls = [];
  deleteStub.access = grant(['shipment:receive_return']);
  deleteStub.list = (route) =>
    reply(route, 200, listResponse([makeAttachment()], { total: 1, page: 1 }));
  deleteStub.singleDelete = (route, id) =>
    reply(route, 200, {
      success: true,
      data: { id, status: 'DELETED' },
      meta: { correlation_id: 'corr-single-del-ok' },
    });
  deleteStub.bulkDelete = (route, body) => {
    const ids = (body as { ids?: string[] })?.ids ?? [];
    return reply(route, 200, {
      success: true,
      data: {
        succeeded_ids: ids,
        failed_ids: [],
        results: ids.map((id) => ({ id, status: 'DELETED' })),
      },
      meta: { correlation_id: 'corr-bulk-del-ok' },
    });
  };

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
      body: `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>SCR-RET-01 Delete</title><style>${css}</style></head><body><div id="root"></div></body></html>`,
    })
  );

  await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    const headers = request.headers();
    if (path === '/api/v1/me' || path === '/api/v1/roles') {
      return deleteStub.access(route, path);
    }
    if (path === ATTACHMENTS_PATH && request.method() === 'GET') {
      deleteStub.listCalls += 1;
      return deleteStub.list(route, url, headers);
    }
    if (path === BULK_DELETE_PATH && request.method() === 'POST') {
      const body = request.postDataJSON();
      deleteStub.bulkCalls.push({ body, auth: headers.authorization ?? '' });
      return deleteStub.bulkDelete(route, body, headers);
    }
    const deleteMatch = /^\/api\/v1\/attachments\/([^/]+)$/.exec(path);
    if (deleteMatch && request.method() === 'DELETE') {
      const id = decodeURIComponent(deleteMatch[1]);
      const body = request.postDataJSON();
      deleteStub.singleCalls.push({ id, body, auth: headers.authorization ?? '' });
      return deleteStub.singleDelete(route, id, body, headers);
    }
    seen.push(`no fixture: ${request.method()} ${path}`);
    return reply(route, 404, {});
  });

  await page.goto(`${ORIGIN}/`);
  await signInAs(page);
  await page.addScriptTag({ content: script });
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
  await expect(page.getByText(STORAGE_KEY_SECRET)).toHaveCount(0);
});

test('single delete requires explicit confirmation, cancels cleanly with focus return, avoids optimistic removal, deletes exact ID, refreshes list, and passes axe', async ({
  page,
}) => {
  const row1 = makeAttachment({ id: ATTACHMENT_ID, file_name: 'hop-rach-1.png' });
  const row2 = makeAttachment({
    id: ATTACHMENT_ID_2,
    file_name: 'thung-mop-2.png',
    file_size: PNG_2.length,
    checksum_sha256: SHA_2,
    entity_id: 'GHN999888',
  });
  let serverItems = [row1, row2];
  deleteStub.list = (route) =>
    reply(route, 200, listResponse(serverItems, { total: serverItems.length, page: 1 }));

  await expect(page.getByTestId('evidence-read-panel')).toBeVisible();
  await page.getByTestId('evidence-refresh').click();
  await expect(page.getByTestId(`evidence-row-${ATTACHMENT_ID}`)).toBeVisible();
  await expect(page.getByTestId(`evidence-row-${ATTACHMENT_ID_2}`)).toBeVisible();
  await expect(page.getByTestId('evidence-panel')).toBeVisible();

  // Check row 1 in bulk selection, then click single delete on row 2 -> must target ONLY explicit row 2.
  await page.getByTestId(`evidence-select-${ATTACHMENT_ID}`).check();
  await expect(page.getByTestId('evidence-bulk-bar')).toContainText('Đã chọn 1 tệp');

  const row2DeleteBtn = page.getByTestId(`evidence-delete-${ATTACHMENT_ID_2}`);
  await row2DeleteBtn.focus();
  await page.keyboard.press('Enter');

  const dialog = page.getByTestId('evidence-delete-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('evidence-delete-dialog-count')).toContainText('1 tệp');
  await expect(page.getByTestId('evidence-delete-dialog-list')).toContainText('thung-mop-2.png');
  await expect(page.getByTestId('evidence-delete-dialog-list')).not.toContainText('hop-rach-1.png');

  // Verify WCAG 2.1 AA on the open confirmation dialog.
  const dialogAxe = await new AxeBuilder({ page })
    .include('[data-testid="evidence-read-panel"]')
    .analyze();
  expect(dialogAxe.violations).toEqual([]);

  // Cancel with Escape -> zero DELETE requests, focus returns to row 2 delete trigger.
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(deleteStub.singleCalls).toHaveLength(0);
  await expect(row2DeleteBtn).toBeFocused();

  // Re-open and hold DELETE in flight -> no optimistic removal and no simultaneous mutations.
  let releaseDelete!: (respond: (route: Route) => Promise<void>) => void;
  const heldDelete = new Promise<(route: Route) => Promise<void>>((done) => {
    releaseDelete = done;
  });
  deleteStub.singleDelete = async (route) => (await heldDelete)(route);

  await row2DeleteBtn.click();
  await expect(dialog).toBeVisible();
  const listCallsBefore = deleteStub.listCalls;
  await page.getByTestId('evidence-delete-confirm').click();
  await expect.poll(() => deleteStub.singleCalls.length).toBe(1);

  expect(deleteStub.singleCalls[0]).toEqual({
    id: ATTACHMENT_ID_2,
    body: { confirm: true },
    auth: expect.stringMatching(/^Bearer /),
  });
  expect(deleteStub.bulkCalls).toHaveLength(0);
  // No optimistic removal while request is in flight.
  await expect(page.getByTestId(`evidence-row-${ATTACHMENT_ID_2}`)).toBeVisible();
  await expect(page.getByTestId('evidence-delete-confirm')).toBeDisabled();
  await expect(page.getByTestId('evidence-delete-cancel')).toBeDisabled();

  // Server completes deletion -> row 2 removed only after refreshed list returns; focus moves to result banner.
  serverItems = [row1];
  releaseDelete((route) =>
    reply(route, 200, {
      success: true,
      data: { id: ATTACHMENT_ID_2, status: 'DELETED' },
      meta: { correlation_id: 'corr-single-ok-2' },
    })
  );

  await expect(dialog).toHaveCount(0);
  await expect.poll(() => deleteStub.listCalls).toBeGreaterThan(listCallsBefore);
  await expect(page.getByTestId(`evidence-row-${ATTACHMENT_ID_2}`)).toHaveCount(0);
  await expect(page.getByTestId(`evidence-row-${ATTACHMENT_ID}`)).toBeVisible();
  const resultBanner = page.getByTestId('evidence-delete-result');
  await expect(resultBanner).toContainText('thung-mop-2.png');
  await expect(resultBanner).toContainText('corr-single-ok-2');
  await expect(resultBanner).toBeFocused();
  // Row 1 remained selected because only explicit row 2 was deleted.
  await expect(page.getByTestId(`evidence-select-${ATTACHMENT_ID}`)).toBeChecked();
});

test('bulk delete scopes selection to current page, cancels cleanly, reports partial failure without raw text, retains only applicable retryable selection, and works on mobile 390px', async ({
  page,
}) => {
  const row1 = makeAttachment({ id: ATTACHMENT_ID, file_name: 'anh-1-xoa-duoc.png' });
  const row2 = makeAttachment({
    id: ATTACHMENT_ID_2,
    file_name: 'anh-2-ngoai-pham-vi.png',
    entity_id: 'GHN-SCOPE',
  });
  const row3 = makeAttachment({
    id: ATTACHMENT_ID_3,
    file_name: 'anh-3-loi-tam-thoi.png',
    entity_id: 'GHN-RETRY',
  });
  const row4Page2 = makeAttachment({
    id: ATTACHMENT_ID_4,
    file_name: 'anh-4-trang-2.png',
    entity_id: 'GHN-P2',
  });
  let page1Items = [row1, row2, row3];

  deleteStub.list = (route, url) => {
    const p = Number(url.searchParams.get('page') || '1');
    if (p === 2) {
      return reply(
        route,
        200,
        listResponse([row4Page2], { total: 21, page: 2, correlation_id: 'corr-p2' })
      );
    }
    return reply(
      route,
      200,
      listResponse(page1Items, {
        total: 20 + page1Items.length,
        page: 1,
        correlation_id: 'corr-p1',
      })
    );
  };

  await expect(page.getByTestId('evidence-read-panel')).toBeVisible();
  await page.getByTestId('evidence-refresh').click();
  await expect(page.getByTestId(`evidence-row-${ATTACHMENT_ID_3}`)).toBeVisible();

  // Select all on page 1 -> navigate to page 2 -> page-1 selection must clear immediately.
  await page.getByTestId('evidence-select-all-desktop').check();
  await expect(page.getByTestId('evidence-bulk-bar')).toContainText('Đã chọn 3 tệp');
  await page.getByTestId('evidence-next-page').click();
  await expect(page.getByTestId(`evidence-row-${ATTACHMENT_ID_4}`)).toBeVisible();
  await expect(page.getByTestId('evidence-bulk-bar')).toHaveCount(0);

  // Return to page 1, select all 3, open bulk confirm, cancel -> zero POST calls & focus returns to bulk delete button.
  await page.getByTestId('evidence-prev-page').click();
  await expect(page.getByTestId(`evidence-row-${ATTACHMENT_ID}`)).toBeVisible();
  await page.getByTestId('evidence-select-all-desktop').check();
  const bulkBtn = page.getByTestId('evidence-bulk-delete');
  await bulkBtn.focus();
  await page.keyboard.press('Enter');

  const dialog = page.getByTestId('evidence-delete-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.getByTestId('evidence-delete-dialog-count')).toContainText('3 tệp');
  await page.getByTestId('evidence-delete-cancel').click();
  await expect(dialog).toHaveCount(0);
  expect(deleteStub.bulkCalls).toHaveLength(0);
  await expect(bulkBtn).toBeFocused();

  // Confirm bulk delete with partial failure:
  // ID_1 succeeds, ID_2 fails SCOPE_FORBIDDEN (retryable: false), ID_3 fails SERVICE_UNAVAILABLE (retryable: true).
  deleteStub.bulkDelete = (route) => {
    page1Items = [row2, row3];
    return reply(route, 200, {
      success: true,
      data: {
        succeeded_ids: [ATTACHMENT_ID],
        failed_ids: [ATTACHMENT_ID_2, ATTACHMENT_ID_3],
        results: [
          { id: ATTACHMENT_ID, status: 'DELETED' },
          {
            id: ATTACHMENT_ID_2,
            status: 'FAILED',
            error_code: 'SCOPE_FORBIDDEN',
            retryable: false,
          },
          {
            id: ATTACHMENT_ID_3,
            status: 'FAILED',
            error_code: 'SERVICE_UNAVAILABLE',
            retryable: true,
          },
        ],
      },
      meta: { correlation_id: 'corr-partial-1' },
    });
  };

  await bulkBtn.click();
  await page.getByTestId('evidence-delete-confirm').click();

  await expect.poll(() => deleteStub.bulkCalls.length).toBe(1);
  expect(deleteStub.bulkCalls[0].body).toEqual({
    confirm: true,
    ids: [ATTACHMENT_ID, ATTACHMENT_ID_2, ATTACHMENT_ID_3],
  });

  // Partial failure banner names succeeded count + both failed files + correlation ID, zero raw text.
  const resultBanner = page.getByTestId('evidence-delete-result');
  await expect(resultBanner).toContainText('Đã xóa 1 / 3 tệp · 2 tệp thất bại');
  await expect(resultBanner).toContainText('anh-2-ngoai-pham-vi.png');
  await expect(resultBanner).toContainText('Ngoài phạm vi kho hoặc chi nhánh được cấp');
  await expect(resultBanner).toContainText('anh-3-loi-tam-thoi.png');
  await expect(resultBanner).toContainText('Dịch vụ kiểm tra quyền tạm thời gián đoạn');
  await expect(resultBanner).toContainText('corr-partial-1');
  await expect(resultBanner).toBeFocused();

  // List refreshed: row1 gone, row2 unchecked (non-retryable), ONLY row3 retained in selection!
  await expect(page.getByTestId(`evidence-row-${ATTACHMENT_ID}`)).toHaveCount(0);
  await expect(page.getByTestId(`evidence-select-${ATTACHMENT_ID_2}`)).not.toBeChecked();
  await expect(page.getByTestId(`evidence-select-${ATTACHMENT_ID_3}`)).toBeChecked();
  await expect(page.getByTestId('evidence-bulk-bar')).toContainText('Đã chọn 1 tệp');

  // Verify mobile 390x844 layout with partial result + retained selection + zero horizontal overflow + axe pass.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByTestId('evidence-mobile-list')).toBeVisible();
  await expect(page.getByTestId(`evidence-mobile-select-${ATTACHMENT_ID_3}`)).toBeChecked();
  const overflowX = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflowX).toBeLessThanOrEqual(0);
  const mobileAxe = await new AxeBuilder({ page })
    .include('[data-testid="evidence-read-panel"]')
    .analyze();
  expect(mobileAxe.violations).toEqual([]);

  // Deliberate later bulk delete on the retained row3 succeeds.
  deleteStub.bulkDelete = (route) => {
    page1Items = [row2];
    return reply(route, 200, {
      success: true,
      data: {
        succeeded_ids: [ATTACHMENT_ID_3],
        failed_ids: [],
        results: [{ id: ATTACHMENT_ID_3, status: 'DELETED' }],
      },
      meta: { correlation_id: 'corr-retry-3' },
    });
  };
  await page.getByTestId('evidence-bulk-delete').click();
  await expect(page.getByTestId('evidence-delete-dialog-count')).toContainText('1 tệp');
  await page.getByTestId('evidence-delete-confirm').click();
  await expect.poll(() => deleteStub.bulkCalls.length).toBe(2);
  expect(deleteStub.bulkCalls[1].body).toEqual({
    confirm: true,
    ids: [ATTACHMENT_ID_3],
  });
  await expect(page.getByTestId('evidence-delete-result')).toContainText('Đã xóa 1 / 1 tệp');
  await expect(page.getByTestId(`evidence-card-${ATTACHMENT_ID_3}`)).toHaveCount(0);
});

test('unknown transport or off-contract delete result locks destructive controls with zero automatic retry until list refresh reconciles state', async ({
  page,
}) => {
  allowHttp(page, `500 /api/v1/attachments/${ATTACHMENT_ID}`, `503 ${ATTACHMENTS_PATH}`);
  await expect(page.getByTestId(`evidence-row-${ATTACHMENT_ID}`)).toBeVisible();

  // 1. Single delete receives HTTP 500 -> unknown transport result -> reconciliation lock.
  deleteStub.singleDelete = (route) => reply(route, 500, failure('INTERNAL_ERROR', true));
  await page.getByTestId(`evidence-delete-${ATTACHMENT_ID}`).click();
  await page.getByTestId('evidence-delete-confirm').click();

  const lockBanner = page.getByTestId('evidence-delete-reconcile-banner');
  await expect(lockBanner).toBeVisible();
  await expect(lockBanner).toContainText('Chưa xác định được kết quả xóa từ máy chủ');
  await expect(lockBanner).toContainText('corr-INTERNAL_ERROR');
  await expect(lockBanner).toBeFocused();

  // Zero automatic retry, row not optimistically removed, destructive controls locked.
  expect(deleteStub.singleCalls).toHaveLength(1);
  await expect(page.getByTestId(`evidence-row-${ATTACHMENT_ID}`)).toBeVisible();
  await expect(page.getByTestId(`evidence-delete-${ATTACHMENT_ID}`)).toBeDisabled();

  // Failed reconciliation refresh (503) keeps the reconciliation lock active.
  deleteStub.list = (route) => reply(route, 503, failure('SERVICE_UNAVAILABLE', true));
  await page.getByTestId('evidence-reconcile-refresh').click();
  await expect(page.getByTestId('state-error')).toBeVisible();
  await expect(lockBanner).toBeVisible();

  // Successful reconciliation refresh unlocks controls and reports fresh state.
  deleteStub.list = (route) =>
    reply(
      route,
      200,
      listResponse([makeAttachment()], { total: 1, page: 1, correlation_id: 'corr-reconciled-1' })
    );
  await page.getByTestId('evidence-reconcile-refresh').click();
  await expect(lockBanner).toHaveCount(0);
  await expect(page.getByTestId('evidence-delete-reconciled')).toContainText('corr-reconciled-1');
  await expect(page.getByTestId(`evidence-delete-${ATTACHMENT_ID}`)).toBeEnabled();

  // 2. Bulk delete returning an unrequested ID on HTTP 200 also locks for reconciliation.
  deleteStub.bulkDelete = (route) =>
    reply(route, 200, {
      success: true,
      data: {
        succeeded_ids: [ATTACHMENT_ID_4],
        failed_ids: [],
        results: [{ id: ATTACHMENT_ID_4, status: 'DELETED' }],
      },
      meta: { correlation_id: 'corr-mismatch-200' },
    });
  await page.getByTestId(`evidence-select-${ATTACHMENT_ID}`).check();
  await page.getByTestId('evidence-bulk-delete').click();
  await page.getByTestId('evidence-delete-confirm').click();

  await expect(lockBanner).toBeVisible();
  await expect(lockBanner).toContainText('corr-mismatch-200');
  expect(deleteStub.bulkCalls).toHaveLength(1);
  await expect(page.getByTestId(`evidence-delete-${ATTACHMENT_ID}`)).toBeDisabled();
});

test('aborts in-flight delete when session ends and drops stale 401/200 so next session is never affected', async ({
  page,
}) => {
  const rowU1 = makeAttachment({ id: ATTACHMENT_ID, file_name: 'u1-evidence.png' });
  const rowU2 = makeAttachment({
    id: ATTACHMENT_ID_3,
    file_name: 'u2-evidence.png',
    entity_id: 'GHTK-U2',
  });
  deleteStub.list = (route) => reply(route, 200, listResponse([rowU1], { total: 1, page: 1 }));
  await expect(page.getByTestId('evidence-read-panel')).toBeVisible();
  await page.getByTestId('evidence-refresh').click();
  await expect(page.getByTestId(`evidence-row-${ATTACHMENT_ID}`)).toBeVisible();

  // Hold u-1's bulk delete in flight, then end u-1's session -> request must abort immediately.
  let releaseBulk!: (respond: (route: Route) => Promise<void>) => void;
  const heldBulk = new Promise<(route: Route) => Promise<void>>((done) => {
    releaseBulk = done;
  });
  deleteStub.bulkDelete = async (route) => (await heldBulk)(route);

  const abortedBulk = page.waitForEvent('requestfailed', (r) => r.url().endsWith(BULK_DELETE_PATH));
  await page.getByTestId(`evidence-select-${ATTACHMENT_ID}`).check();
  await page.getByTestId('evidence-bulk-delete').click();
  await page.getByTestId('evidence-delete-confirm').click();
  await expect.poll(() => deleteStub.bulkCalls.length).toBe(1);

  await page.evaluate(() => (window as unknown as { endSession: () => void }).endSession());
  await abortedBulk;
  await expect(page.getByTestId('evidence-read-panel')).toHaveCount(0);

  // Sign in as u-2 and release u-1's stale 401 -> u-2 stays signed in with clean list and no u-1 banner/selection.
  deleteStub.list = (route) =>
    reply(route, 200, listResponse([rowU2], { total: 1, page: 1, correlation_id: 'corr-u2-list' }));
  await mountFreshSession(page, 'u-2', 'session-u2');
  releaseBulk((route) => reply(route, 401, failure('SESSION_INVALID')).catch(() => undefined));

  await expect(page.getByTestId(`evidence-row-${ATTACHMENT_ID_3}`)).toBeVisible();
  await expect(page.getByTestId('evidence-table')).not.toContainText('u1-evidence.png');
  await expect(page.getByTestId('evidence-delete-result')).toHaveCount(0);
  await expect(page.getByTestId('evidence-delete-reconcile-banner')).toHaveCount(0);
  await expect(page.getByTestId('evidence-bulk-bar')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toMatch(/\.session-u2$/);
});
