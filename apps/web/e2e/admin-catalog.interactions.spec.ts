import { test, expect } from '@playwright/test';
import { CORR, LIVE, list, registerCatalogHarness, revision, serve } from './admin-catalog-harness';

registerCatalogHarness();

const DRAFT = 'CATALOG-2026-12-01';

test('AC-ADM-01-09: revisions newest first with counts, the live badge and the live revision', async ({
  page,
}) => {
  let release: () => void = () => {};
  const held = new Promise<void>((done) => (release = done));
  const data = [
    revision(DRAFT, { fee_components: 1 }),
    revision(LIVE, { carriers: 4, services: 1200, mappings: 2, unmapped_mappings: 1 }),
  ];
  const seen = await serve(page, async () => {
    await held;
    return list(data);
  });

  await expect(
    page.getByRole('status').filter({ hasText: 'Đang tải phiên bản danh mục' })
  ).toBeVisible();
  release();
  const table = page.getByTestId('revision-table');
  await expect(table.locator('tbody tr')).toHaveCount(2);
  expect(seen).toEqual(['GET']);
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Danh mục hãng vận chuyển');

  // Server order is kept: the newer draft first, then the live revision.
  await expect(table.locator('tbody tr').first()).toHaveAttribute(
    'data-testid',
    `revision-row-${DRAFT}`
  );
  const live = page.getByTestId(`revision-row-${LIVE}`);
  await expect(live).toContainText('Đang phục vụ cửa hàng');
  await expect(page.getByTestId(`revision-row-${DRAFT}`)).not.toContainText('Đang phục vụ');
  await expect(page.getByTestId(`carriers-${LIVE}`)).toHaveText('4');
  await expect(page.getByTestId(`services-${LIVE}`)).toHaveText('1.200');
  await expect(page.getByTestId(`unmapped_mappings-${LIVE}`).locator('.badge-warn')).toHaveText(
    '1'
  );
  await expect(page.getByTestId(`unmapped_mappings-${DRAFT}`).locator('.badge-warn')).toHaveCount(
    0
  );
  await expect(page.getByTestId(`fee_components-${DRAFT}`)).toHaveText('1');
  await expect(page.getByTestId(`carriers-${DRAFT}`)).toHaveText('0');
  await expect(page.getByTestId('live-revision')).toHaveText(
    `Cửa hàng đang đọc phiên bản ${LIVE}.`
  );
  await expect(page.getByTestId('state-truncated')).toHaveCount(0);
  await expect(page.getByText(`Mã tra cứu: ${CORR}`)).toBeVisible();

  await page.getByRole('button', { name: 'Tải lại' }).click();
  await expect.poll(() => seen.length).toBe(2);
  await expect(table.locator('tbody tr')).toHaveCount(2);
});

test('AC-ADM-01-09: an empty catalog and a live revision without rows', async ({ page }) => {
  let answer = list([]);
  await serve(page, () => answer);
  const empty = page.getByTestId('state-empty');
  await expect(empty).toContainText('Danh mục chưa có phiên bản nào');
  await expect(empty).toContainText(`Cửa hàng đang đọc phiên bản ${LIVE}`);
  await expect(empty).toContainText('chưa có dòng nào');
  await expect(page.getByTestId('revision-table')).toHaveCount(0);

  answer = list([revision(DRAFT, { carriers: 1 })]);
  await page.getByRole('button', { name: 'Tải lại' }).click();
  await expect(page.getByTestId(`revision-row-${DRAFT}`)).toBeVisible();
  await expect(page.getByTestId('live-revision')).toContainText('chưa có dòng nào');
});

test('AC-ADM-01-09: a truncated answer says older revisions are left out', async ({ page }) => {
  const data = Array.from({ length: 100 }, (_, i) =>
    revision(`CATALOG-2030-01-${String(100 - i).padStart(3, '0')}`)
  );
  await serve(page, () => list(data, true));
  await expect(page.getByTestId('revision-table').locator('tbody tr')).toHaveCount(100);
  await expect(page.getByTestId('state-truncated')).toContainText(
    'Chỉ hiển thị 100 phiên bản mới nhất'
  );
});
