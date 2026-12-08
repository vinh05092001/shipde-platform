import { expect, type Page } from '@playwright/test';

export async function checkInfoHint(page: Page, label: string, text: RegExp) {
  const toggle = page.getByRole('button', { name: label, exact: true });
  const hint = page.getByText(text);
  await expect(toggle).toHaveAttribute('aria-expanded', 'false');
  await expect(hint).toBeHidden();
  await toggle.focus();
  await page.keyboard.press('Enter');
  await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  await expect(hint).toBeVisible();
  await expect(hint).toHaveAttribute('id', (await toggle.getAttribute('aria-controls'))!);
  await toggle.click();
  await expect(hint).toBeHidden();
}
