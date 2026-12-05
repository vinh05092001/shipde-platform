import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import {
  buildBundle,
  failure,
  IMPORT,
  matched,
  openPage,
  SERVER_TEXT,
  type Harness,
  type Stub,
} from './waybill-matching-harness';

// FEAT-MAT-01 Slice C1 (AC-MAT-01-18…19, D22–D23). Stubbed transport: proves how the screen reads
// the stored per-line results after the counts. Every action waits for the previous answer to render.
let script: string;
test.beforeAll(async () => {
  script = await buildBundle();
});

let h: Harness;
test.beforeEach(() => {
  h = { answers: [matched(200)], posts: 0, problems: [], lines: [], gets: [] };
});
test.afterEach(async ({ page }) => {
  expect(h.problems).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
});

const SHIP = 'dddddddd-0000-4000-8000-000000000004';
const line = (row_number: number, over: Record<string, unknown> = {}) => ({
  row_number,
  waybill: `GHN${row_number}`,
  rule: 'PRIMARY_EXACT',
  status: 'MATCHED',
  reason: null,
  shipment_id: SHIP,
  shipment_in_scope: true,
  ...over,
});
const lines = (items: unknown[], next_cursor: string | null = null): Stub => ({
  status: 200,
  json: {
    data: {
      import_id: IMPORT,
      carrier_account_id: 'bbbbbbbb-0000-4000-8000-000000000002',
      items,
      next_cursor,
    },
    meta: { correlation_id: 'corr-lines' },
  },
});

const loadButton = (page: Page) => page.getByTestId('match-lines-load');

async function showCounts(page: Page) {
  await openPage(page, script, h);
  await page.getByTestId('match-run').click();
  await expect(page.getByTestId('match-result')).toBeVisible();
}

test('AC-MAT-01-18: nothing is read until asked; each click reads one page and appends it', async ({
  page,
}) => {
  h.lines = [
    lines(
      [
        line(1),
        line(2, { status: 'NO_MATCH', reason: 'NO_CANDIDATE', shipment_id: null }),
        line(3, { shipment_id: null, shipment_in_scope: false }),
      ],
      'next-1'
    ),
    lines([
      line(4, {
        rule: 'SECONDARY_EXACT',
        status: 'AMBIGUOUS',
        reason: 'AMBIGUOUS_CANDIDATES',
        shipment_id: null,
      }),
    ]),
  ];
  await showCounts(page);
  expect(h.gets).toEqual([]);
  await expect(loadButton(page)).toHaveText('Xem kết quả từng dòng');

  await loadButton(page).click();
  await expect(page.getByTestId('match-line-3')).toContainText('Ngoài phạm vi của bạn');
  await expect(page.getByTestId('match-line-1')).toContainText(SHIP);
  await expect(page.getByTestId('match-line-2')).toContainText('Không có vận đơn nào khớp');
  expect(h.gets).toEqual(['']);
  await expect(loadButton(page)).toHaveText('Tải thêm dòng');

  await loadButton(page).click();
  await expect(page.getByTestId('match-line-4')).toContainText('Mã đơn nguồn');
  await expect(page.getByTestId('match-line-1')).toBeVisible();
  expect(h.gets).toEqual(['', '?cursor=next-1']);
  await expect(loadButton(page)).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('AC-MAT-01-19: no answer or an off-contract page is unknown; retry keeps the rows', async ({
  page,
}) => {
  h.lines = [
    lines([line(1)], 'next-1'),
    'drop',
    { ...lines([line(1)]), offContract: true },
    lines([line(2)]),
  ];
  await showCounts(page);
  await loadButton(page).click();
  await expect(page.getByTestId('match-line-1')).toBeVisible();
  await loadButton(page).click();
  const unknown = page.getByTestId('match-lines-error-unknown');
  await expect(unknown).toContainText('Chưa tải được kết quả từng dòng');
  await expect(loadButton(page)).toHaveText('Thử lại');
  await loadButton(page).click();
  // Row 1 again after row 1 breaks the order: still unknown, with the lookup code.
  await expect(unknown).toContainText('Mã tra cứu: corr-lines');
  await loadButton(page).click();
  await expect(page.getByTestId('match-line-2')).toBeVisible();
  await expect(page.getByTestId('match-line-1')).toBeVisible();
  expect(h.gets).toEqual(['', '?cursor=next-1', '?cursor=next-1', '?cursor=next-1']);
});

for (const [status, code, kind, text] of [
  [403, 'FORBIDDEN', 'forbidden', 'chưa được cấp quyền xem'],
  [404, 'RESOURCE_NOT_FOUND', 'not_found', 'Không tìm thấy bảng kê này'],
  [409, 'IMPORT_NOT_STAGED', 'not_staged', 'Bảng kê đang bị chặn'],
] as const) {
  test(`AC-MAT-01-19: ${status} ${code} shows fixed text with the lookup code`, async ({
    page,
  }) => {
    h.lines = [failure(status, code)];
    await showCounts(page);
    await loadButton(page).click();
    const alert = page.getByTestId(`match-lines-error-${kind}`);
    await expect(alert).toContainText(text);
    await expect(alert).toContainText(`corr-${status}`);
    await expect(loadButton(page)).toHaveCount(0);
  });
}

test('AC-MAT-01-19: a 401 for the stored session signs out', async ({ page }) => {
  h.lines = [failure(401, 'SESSION_INVALID')];
  await showCounts(page);
  await loadButton(page).click();
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});
