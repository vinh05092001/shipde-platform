import { expect, test } from '@playwright/test';

test('built carrier catalog shows the seeded carrier grid', async ({ page }) => {
  expect(process.platform, 'Use the pinned Linux visual fixture').toBe('linux');
  expect(
    process.env.SHIPDE_VISUAL_STORAGE_STATE,
    'Supply the disposable shop session'
  ).toBeTruthy();
  await page.goto('/settings/carriers');
  await page.getByTestId('tab-catalog').click();
  const catalog = page.getByTestId('carrier-catalog-view');
  const grid = catalog.getByTestId('carrier-grid');
  await expect(grid).toBeVisible();
  await expect(grid.locator('article[data-testid^="carrier-card-"]').first()).toBeVisible();
  await expect(catalog.getByRole('alert')).toHaveCount(0);
  await page.evaluate(() => document.fonts.ready.then(() => undefined));

  await expect(grid).toHaveScreenshot('carrier-catalog-grid.png', {
    animations: 'disabled',
    caret: 'hide',
    scale: 'css',
  });
});
