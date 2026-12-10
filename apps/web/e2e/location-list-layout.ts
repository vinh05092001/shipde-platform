import { expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

export async function addLocationStyles(page: Page) {
  const require = createRequire(resolve('package.json'));
  const tailwind = require('@tailwindcss/postcss');
  const postcss = createRequire(require.resolve('@tailwindcss/postcss'))('postcss');
  const from = resolve('src/app/globals.css');
  const source = readFileSync(from, 'utf8').replace(/^@import url\([^)]*\);/m, '');
  const css = await postcss([tailwind({ base: process.cwd() })]).process(source, { from });
  await page.addStyleTag({ content: css.css });
}

export async function checkLocationLayout(page: Page, rowId: string) {
  await addLocationStyles(page);
  await page.evaluate(() => {
    document.documentElement.lang = 'vi';
    document.title = 'Cài đặt cửa hàng';
    document.getElementById('root')!.id = 'shell-content';
  });
  const row = page.getByTestId(rowId);
  const trigger = row.getByRole('button', { name: /^Thao tác với / });
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await expect(row).toHaveCSS('display', width === 390 ? 'grid' : 'table-row');
    await expect(page.getByRole('main')).toHaveCSS('padding-left', width === 390 ? '16px' : '24px');
    await expect(row.getByRole('button')).toHaveCount(1);
    await trigger.focus();
    await page.keyboard.press('Enter');
    await expect(trigger).toHaveAttribute('aria-expanded', 'true');
    await expect(row.getByRole('button', { name: /^Chỉnh sửa/ })).toBeVisible();
    const panel = page.locator('[id="' + (await trigger.getAttribute('aria-controls')) + '"]');
    const bounds = await panel.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      width
    );
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  }
}
