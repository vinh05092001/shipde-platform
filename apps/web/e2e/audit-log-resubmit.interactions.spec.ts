import { test, expect, type Page } from '@playwright/test';
import { auditHarness, event, failure, hold, id, list } from './audit-log-fixtures';

// FEAT-ADM-03 Slice B, round-2 review (D10.5): every accepted filter submission starts a new load,
// even when the filter equals the applied one (also after trimming), so the old page, cursor and
// any refused-filter alert disappear at once and a fresh first page is requested.
const h = auditHarness();
const row = (page: Page, n: number) => page.getByTestId(`audit-row-${id(n)}`);
const BRANCH = { limit: '25', entity_type: 'Branch' };

async function expectFreshLoad(page: Page) {
  await expect(page.getByTestId('audit-loading')).toBeVisible();
  await expect(page.locator('[data-testid^="audit-row-"]')).toHaveCount(0);
  await expect(page.getByTestId('audit-load-more')).toHaveCount(0);
  await expect(page.getByTestId('audit-invalid-filter')).toHaveCount(0);
  for (const control of ['audit-filter-apply', 'audit-filter-clear', 'audit-refresh'])
    await expect(page.getByTestId(control)).toBeDisabled();
}

for (const [name, typed] of [
  ['the same filter', 'Branch'],
  ['the same filter after trimming', '  Branch '],
] as const) {
  test(`resubmitting ${name} after Tải thêm drops page 2 and its cursor`, async ({ page }) => {
    let held: ReturnType<typeof hold> | null = null;
    h.handler = async (route, q) => {
      if (q.cursor === 'c1') return route.fulfill(list([event(2)], 'c2'));
      if (q.cursor) return route.fulfill(list([event(3)], null));
      if (held) await held.gate;
      return route.fulfill(list([event(1)], 'c1'));
    };
    await h.open(page);
    await expect(row(page, 1)).toBeVisible();
    await page.getByLabel('Loại đối tượng').fill('Branch');
    await page.getByTestId('audit-filter-apply').click();
    await expect.poll(() => h.queries.length).toBe(2);
    await expect(page.getByTestId('audit-load-more')).toBeEnabled();
    await page.getByTestId('audit-load-more').click();
    await expect(row(page, 2)).toBeVisible();

    held = hold();
    await page.getByLabel('Loại đối tượng').fill(typed);
    await page.getByLabel('Loại đối tượng').press('Enter');
    await expectFreshLoad(page);
    held.release();
    await expect(row(page, 1)).toBeVisible();
    await expect(row(page, 2)).toHaveCount(0);
    // Tải thêm continues from the fresh first page, never from the dropped page-2 cursor.
    await page.getByTestId('audit-load-more').click();
    await expect(row(page, 2)).toBeVisible();
    expect(h.queries).toEqual([
      { limit: '25' },
      BRANCH,
      { ...BRANCH, cursor: 'c1' },
      BRANCH,
      { ...BRANCH, cursor: 'c1' },
    ]);
  });
}

test('resubmitting a refused filter clears the alert and asks again', async ({ page }) => {
  h.allow(page, 400);
  const held = hold();
  let refused = 0;
  h.handler = async (route, q) => {
    if (!q.entity_type) return route.fulfill(list([event(1)], null));
    refused += 1;
    if (refused === 1)
      return route.fulfill(
        failure(400, 'bad-1', [{ field: 'entity_type', code: 'INVALID_FORMAT' }])
      );
    await held.gate;
    return route.fulfill(list([event(4)], null));
  };
  await h.open(page);
  await expect(row(page, 1)).toBeVisible();
  await page.getByLabel('Loại đối tượng').fill('Branch');
  await page.getByTestId('audit-filter-apply').click();
  await expect(page.getByTestId('audit-invalid-filter')).toBeVisible();

  await page.getByTestId('audit-filter-apply').click();
  await expectFreshLoad(page);
  held.release();
  await expect(row(page, 4)).toBeVisible();
  expect(h.queries).toEqual([{ limit: '25' }, BRANCH, BRANCH]);
});

test('Clear takes the same fresh-load path as Lọc', async ({ page }) => {
  const held = hold();
  let calls = 0;
  h.handler = async (route) => {
    calls += 1;
    if (calls === 3) await held.gate;
    return route.fulfill(list([event(calls)], 'c'));
  };
  await h.open(page);
  await page.getByLabel('Hành động').fill('BRANCH_UPDATED');
  await page.getByTestId('audit-filter-apply').click();
  await expect(row(page, 2)).toBeVisible();
  await page.getByTestId('audit-filter-clear').click();
  await expectFreshLoad(page);
  held.release();
  await expect(row(page, 3)).toBeVisible();
  expect(h.queries).toEqual([
    { limit: '25' },
    { limit: '25', action: 'BRANCH_UPDATED' },
    { limit: '25' },
  ]);
});
