import AxeBuilder from '@axe-core/playwright';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';

// FEAT-SHP-01 Slice B (AC-SHP-01-09): the real DraftSection against stubbed getShipmentDraft,
// updateShipmentDraft and listShipmentDraftVersions answers. Fails on page errors, console errors,
// foreign or failed requests and any HTTP error the test did not declare.
const ORIGIN = 'http://shipment-draft.test';
const ID = '7d0c1f8e-2a4b-4c6d-8e9f-0a1b2c3d4e5f';
const USER = '11111111-2222-4333-8444-555555555555';
const content = {
  weight_gram: 500,
  length_cm: null,
  width_cm: null,
  height_cm: null,
  declared_value_vnd: 300000,
  cod_vnd: 250000,
  fee_payer: 'RECIPIENT',
  note: null,
};
const at = '2026-12-03T02:15:00.000Z';
const draft = (version: number, extra: object = {}) => ({
  status: 200,
  json: {
    data: {
      id: ID,
      source_order_id: USER,
      status: 'DRAFT',
      version,
      ...content,
      created_by: USER,
      created_at: at,
      updated_by: USER,
      updated_at: at,
      ...extra,
    },
    meta: { correlation_id: `corr-draft-${version}` },
  },
});
const versions = (current: number, total = current, page = 1) => ({
  status: 200,
  json: {
    data: Array.from({ length: Math.min(20, total - (page - 1) * 20) }, (_, i) => ({
      version: current - (page - 1) * 20 - i,
      ...content,
      created_by: USER,
      created_at: at,
    })),
    meta: { correlation_id: 'corr-v', page, page_size: 20, total, current_version: current },
  },
});
const failure = (status: number, code = 'X', extra: object = {}) => ({
  status,
  json: {
    error: { code, message: 'backend diagnostic secret', retryable: status >= 500, ...extra },
    meta: { correlation_id: `corr-${status}` },
  },
});

let script: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require(createRequire(require.resolve('tsx')).resolve('esbuild'));
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { DraftSection } from './src/features/shipment-drafts/DraftSection';
        createRoot(document.getElementById('root')).render(
          <DraftSection id="${ID}" token="tok-1"
            onExpired={() => sessionStorage.setItem('expired', '1')} />);`,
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

type Reply = Parameters<Route['fulfill']>[0];
type Queue = (Reply | Promise<Reply>)[];
const state = new WeakMap<
  Page,
  { problems: string[]; allowed: number[]; patches: unknown[]; pages: string[] }
>();
let gets: Queue;
let patches: Queue;
let lists: Queue;

async function open(page: Page, queues: { get?: Queue; patch?: Queue; list?: Queue }) {
  gets = queues.get ?? [draft(3)];
  patches = queues.patch ?? [];
  lists = queues.list ?? [versions(3), versions(4)];
  await page.goto(`${ORIGIN}/`);
  await page.addScriptTag({ content: script });
  await expect(page.getByTestId('draft-version')).toHaveText(/Phiên bản \d/);
}

test.beforeEach(async ({ page }) => {
  const s = {
    problems: [] as string[],
    allowed: [] as number[],
    patches: [] as unknown[],
    pages: [] as string[],
  };
  state.set(page, s);
  page.on('pageerror', (e) => s.problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
      s.problems.push(`console: ${m.text()}`);
  });
  page.on('request', (r) => {
    if (new URL(r.url()).origin !== ORIGIN) s.problems.push(`foreign: ${r.url()}`);
  });
  page.on('requestfailed', (r) => s.problems.push(`failed: ${r.url()}`));
  page.on('response', (r) => {
    if (r.status() >= 400 && !s.allowed.includes(r.status()))
      s.problems.push(`HTTP ${r.status()}: ${r.url()}`);
  });
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<main id="root"></main>' })
  );
  await page.route(`${ORIGIN}/api/v1/shipment-drafts/**`, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    expect(request.headers().authorization).toBe('Bearer tok-1');
    if (url.pathname.endsWith('/versions')) {
      s.pages.push(url.search);
      return route.fulfill(await (lists.shift() ?? versions(3)));
    }
    expect(url.pathname).toBe(`/api/v1/shipment-drafts/${ID}`);
    if (request.method() === 'PATCH') {
      s.patches.push(request.postDataJSON());
      return route.fulfill(await (patches.shift() ?? failure(500)));
    }
    expect(request.method()).toBe('GET');
    return route.fulfill(await (gets.shift() ?? draft(3)));
  });
});

test.afterEach(async ({ page }) => {
  expect(state.get(page)?.problems).toEqual([]);
});

const allow = (page: Page, ...codes: number[]) => state.get(page)?.allowed.push(...codes);
const sent = (page: Page) => state.get(page)?.patches ?? [];
const cod = (page: Page) => page.getByLabel('Tiền thu hộ COD (VND)');
const saveButton = (page: Page) => page.getByRole('button', { name: 'Lưu phiên bản mới' });
const deferred = () => {
  let release!: (r: Reply) => void;
  const promise = new Promise<Reply>((r) => (release = r));
  return { promise, release };
};

test('a save sends only the change from the loaded version and shows the new one', async ({
  page,
}) => {
  const reply = deferred();
  await open(page, { patch: [reply.promise] });
  await expect(page.getByTestId('draft-versions').getByRole('row')).toHaveCount(4);
  await cod(page).fill('260000');
  await page.getByLabel('Người trả phí').selectOption('SHOP');
  await saveButton(page).click();
  await expect(page.getByRole('status').filter({ hasText: 'Đang lưu…' })).toBeVisible();
  // Enter and further presses while pending send nothing more.
  await cod(page).press('Enter');
  await expect(cod(page)).toHaveAttribute('readonly', '');
  reply.release(draft(4, { cod_vnd: 260000, fee_payer: 'SHOP' }));
  await expect(page.getByTestId('draft-saved')).toHaveText('Đã lưu phiên bản 4.');
  await expect(page.getByTestId('draft-version')).toHaveText('Phiên bản 4');
  await expect(page.getByTestId('draft-versions')).toContainText('4 (hiện tại)');
  expect(sent(page)).toEqual([{ version: 3, cod_vnd: 260000, fee_payer: 'SHOP' }]);
  const axe = new AxeBuilder({ page }).include('#root');
  expect((await axe.analyze()).violations).toEqual([]);
});

test('409 keeps the typed values; reload takes the new version and the next save uses it', async ({
  page,
}) => {
  allow(page, 409);
  await open(page, {
    get: [draft(3), draft(5, { note: 'Giao giờ hành chính' })],
    patch: [
      failure(409, 'VERSION_CONFLICT', { current_version: 5 }),
      draft(6, { cod_vnd: 270000 }),
    ],
    list: [versions(3), versions(5), versions(6)],
  });
  await cod(page).fill('270000');
  await saveButton(page).click();
  const conflict = page.getByTestId('draft-conflict');
  await expect(conflict).toContainText('phiên bản 5');
  await expect(cod(page)).toHaveValue('270000');
  await conflict.getByRole('button', { name: 'Tải phiên bản mới nhất' }).click();
  await expect(page.getByTestId('draft-reloaded')).toContainText('Đã tải phiên bản 5');
  await expect(page.getByTestId('draft-version')).toHaveText('Phiên bản 5');
  await expect(cod(page)).toHaveValue('270000');
  // Untouched fields take the other save's values, so its note is kept, not cleared.
  await expect(page.getByLabel('Ghi chú cho hãng')).toHaveValue('Giao giờ hành chính');
  await saveButton(page).click();
  await expect(page.getByTestId('draft-saved')).toHaveText('Đã lưu phiên bản 6.');
  expect(sent(page)).toEqual([
    { version: 3, cod_vnd: 270000 },
    { version: 5, cod_vnd: 270000 },
  ]);
  await expect(page.getByText('backend diagnostic')).toHaveCount(0);
});

test('an unknown outcome freezes the request; retry resends it exactly', async ({ page }) => {
  allow(page, 503);
  await open(page, { patch: [failure(503, 'SERVICE_UNAVAILABLE'), draft(4, { cod_vnd: 1 })] });
  await cod(page).fill('1');
  await saveButton(page).click();
  const uncertain = page.getByTestId('draft-uncertain');
  await expect(uncertain).toContainText('corr-503');
  await expect(cod(page)).toHaveAttribute('readonly', '');
  await uncertain.getByRole('button', { name: 'Thử lưu lại' }).click();
  await expect(page.getByTestId('draft-saved')).toHaveText('Đã lưu phiên bản 4.');
  expect(sent(page)).toEqual([
    { version: 3, cod_vnd: 1 },
    { version: 3, cod_vnd: 1 },
  ]);
});

test('every invalid field is listed and nothing is sent; a 400 sends nothing again', async ({
  page,
}) => {
  allow(page, 400);
  await open(page, {
    patch: [
      failure(400, 'VALIDATION_ERROR', {
        fields: [{ field: 'cod_vnd', code: 'INVALID', message: 'x' }],
      }),
    ],
  });
  await page.getByLabel('Khối lượng (gram)').fill('1,5');
  await page.getByLabel('Dài (cm)').fill('10');
  await cod(page).fill('-1');
  await saveButton(page).click();
  await expect(page.getByTestId('draft-problems')).toContainText('Có 3 trường cần sửa');
  expect(sent(page)).toEqual([]);
  await page.getByLabel('Khối lượng (gram)').fill('600');
  await page.getByLabel('Dài (cm)').fill('');
  await cod(page).fill('5');
  await saveButton(page).click();
  await expect(page.getByTestId('draft-rejected')).toContainText('Tiền thu hộ COD (VND)');
  await expect(saveButton(page)).toBeEnabled();
  await page.getByLabel('Ghi chú cho hãng').fill('Gọi trước khi giao');
  await expect(page.getByTestId('draft-rejected')).toBeVisible();
  expect(sent(page)).toHaveLength(1);
});

test('403 on save locks editing at once; 401 on load signs out', async ({ page }) => {
  allow(page, 403, 401);
  await open(page, { patch: [failure(403, 'PERMISSION_DENIED')] });
  await cod(page).fill('9');
  await saveButton(page).click();
  await expect(page.getByTestId('draft-forbidden')).toBeVisible();
  await expect(saveButton(page)).toHaveCount(0);
  await expect(cod(page)).toHaveAttribute('readonly', '');
  gets = [failure(401, 'SESSION_INVALID', { next_action: 'LOGIN' })];
  await page.reload();
  await page.addScriptTag({ content: script });
  await expect(page.getByTestId('draft-load-error')).toContainText('Phiên đăng nhập đã hết hạn');
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('expired'))).toBe('1');
});

test('history pages through older versions; a non-draft is read-only', async ({ page }) => {
  await open(page, {
    get: [draft(25, { status: 'CREATING' })],
    list: [versions(25, 25, 1), versions(25, 25, 2), versions(25, 25, 1)],
  });
  await expect(page.getByText('không sửa được nữa')).toBeVisible();
  await expect(saveButton(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Cũ hơn' }).click();
  await expect(page.getByText('Trang 2/2')).toBeVisible();
  await expect(page.getByTestId('draft-versions').getByRole('row')).toHaveCount(6);
  await page.getByRole('button', { name: 'Mới hơn' }).click();
  await expect(page.getByText('Trang 1/2')).toBeVisible();
  expect(state.get(page)?.pages).toEqual([
    '?page=1&page_size=20',
    '?page=2&page_size=20',
    '?page=1&page_size=20',
  ]);
});
