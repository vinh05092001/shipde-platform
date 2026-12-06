import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { LIST, list, policy, roles } from './claim-policies-harness';

const alias = '/reconciliation/rates';
const target = alias + '/claims';
const token = 'synthetic-rates-reader';
const reader = { id: 'rates-reader', full_name: 'Kế toán mẫu', role: 'ACCOUNTANT' };
const draft = policy(1, { source_reference: 'Phụ lục thử nghiệm về hàng hư hỏng' });
const otherDraft = policy(2, { carrier_code: 'VIETTEL_POST', claim_category: 'LOST' });

// Follow the actual tab order, including the responsive shell before the policy table.
async function tabTo(page: Page, control: Locator) {
  const visited = new Set<number>();
  for (;;) {
    await page.keyboard.press('Tab');
    if (await control.evaluate((el) => el === document.activeElement)) return;
    const position = await page.evaluate(() =>
      Array.from(document.querySelectorAll('*')).indexOf(document.activeElement!)
    );
    expect(visited.has(position), 'Tab order cycled before reaching policy details').toBe(false);
    visited.add(position);
  }
}

test.use({ serviceWorkers: 'block' });

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  for (const entry of [alias, target]) {
    test(`${entry} policy details with keyboard at ${viewport.width}x${viewport.height}`, async ({
      page,
      baseURL,
    }, testInfo) => {
      const errors: string[] = [];
      const origin = new URL(baseURL!).origin;
      await page.setViewportSize(viewport);
      await page.addInitScript(
        ({ origin, reader, token }) => {
          if (location.origin !== origin) return;
          localStorage.setItem('shipde_user', JSON.stringify(reader));
          localStorage.setItem(
            'shipde_merchant',
            JSON.stringify({ id: 'rates-shop', name: 'Shop mẫu' })
          );
          localStorage.setItem('shipde_token', token);
        },
        { origin, reader, token }
      );
      page.on('pageerror', (error) => errors.push(error.message));
      page.on('console', (msg) => {
        if (msg.type() === 'error') errors.push(msg.text());
      });
      await page.route('**/*', async (route) => {
        const request = route.request();
        const url = new URL(request.url());
        if (request.method() === 'GET' && url.hostname === 'fonts.googleapis.com') {
          return route.fulfill({ contentType: 'text/css', body: '' });
        }
        if (url.pathname.startsWith('/api/')) {
          expect(request.method()).toBe('GET');
          expect(request.headers().authorization).toBe('Bearer ' + token);
          if (url.pathname === '/api/v1/me') return route.fulfill({ json: { data: reader } });
          if (url.pathname === '/api/v1/roles') return route.fulfill({ json: roles() });
          if (url.pathname === LIST) {
            expect(url.searchParams.get('page')).toBe('1');
            return route.fulfill(list([draft, otherDraft]));
          }
          if (url.pathname === LIST + '/' + draft.id) {
            return route.fulfill({
              json: { data: draft, meta: { correlation_id: 'corr-review' } },
            });
          }
        } else if (url.origin === origin && request.method() === 'GET') {
          return route.continue();
        }
        errors.push(`Unexpected ${request.method()} ${url.pathname}`);
        await route.abort();
      });

      await page.goto(entry);
      await expect(page).toHaveURL(origin + target);
      await expect(page.locator('html')).toHaveAttribute('lang', 'vi');
      const title = 'Chính sách khiếu nại';
      await expect(page.getByRole('heading', { level: 1, name: title })).toBeVisible();
      const tabs = page.getByRole('navigation', { name: 'Biểu giá và chính sách' });
      await expect(tabs.getByRole('link', { name: title, exact: true })).toHaveAttribute(
        'aria-current',
        'page'
      );
      const row = page.getByTestId(`policy-row-${draft.id}`);
      await expect(row).toContainText('Bản nháp');
      const review = row.getByRole('link', { name: 'Mở xét duyệt GHN Hư hỏng v1' });
      await expect(review).toHaveAttribute('href', target + '/' + draft.id + '/review');
      const toggle = row.getByRole('button');
      const detail = page.getByTestId(`policy-detail-${draft.id}`);
      await tabTo(page, review);
      await page.keyboard.press('Tab');
      await expect(toggle).toBeFocused();
      await expect(toggle).toHaveAttribute('aria-controls', (await detail.getAttribute('id'))!);
      if (viewport.width === 1440) {
        await expect(page.getByRole('columnheader', { name: 'Hạn khiếu nại' })).toBeInViewport();
        await expect(row).toHaveCSS('display', 'table-row');
      } else {
        for (const label of [
          'Hãng',
          'Loại khiếu nại',
          'Phiên bản',
          'Trạng thái',
          'Hạn khiếu nại',
          'Hiệu lực',
        ]) {
          await expect(row.getByText(label, { exact: true })).toBeVisible();
        }
      }

      for (const expanded of [false, true]) {
        if (expanded) await page.keyboard.press('Enter');
        await expect(toggle).toBeFocused();
        await expect(toggle).toHaveAccessibleName(expanded ? /^Ẩn chi tiết/ : /^Xem chi tiết/);
        await expect(toggle).toHaveAttribute('aria-expanded', String(expanded));
        await expect(toggle).toBeInViewport();
        expect(await toggle.evaluate((el) => el.matches(':focus-visible'))).toBe(true);
        await expect(toggle).toHaveCSS('outline-style', 'solid');
        await expect(toggle).toHaveCSS('outline-width', '2px');
        if (expanded) {
          await expect(detail).toContainText(draft.source_reference);
          await expect(page.getByTestId(`policy-detail-${otherDraft.id}`)).toBeHidden();
        }
        await expect(detail).toBeVisible({ visible: expanded });
        const state = expanded ? 'expanded' : 'collapsed';
        // Focusing the last cell used to scroll the table sideways while the page still fit.
        for (const field of [
          row.getByText('GHN', { exact: true }),
          row.getByText('Hư hỏng', { exact: true }),
          row.getByText('v1', { exact: true }),
          row.getByText('Bản nháp', { exact: true }),
          row.getByText('7 ngày sau khi giao thành công', { exact: true }),
          row.getByText('01/12/2026 – không thời hạn', { exact: true }),
          review,
          toggle,
        ]) {
          await expect(field).toBeInViewport({ ratio: 1 });
        }
        if (viewport.width === 390) {
          const deadline = row.getByText('7 ngày sau khi giao thành công', { exact: true });
          expect(
            await deadline.evaluate((el) => {
              const range = document.createRange();
              range.selectNodeContents(el);
              return new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size;
            })
          ).toBeLessThanOrEqual(2);
        }
        const ids = await page.locator('[id]').evaluateAll((els) => els.map((el) => el.id));
        expect(new Set(ids).size).toBe(ids.length);
        const overflow = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        );
        expect.soft(overflow, state + ' horizontal overflow').toBe(0);
        const screenshot = testInfo.outputPath(state + '-focused.png');
        await page.screenshot({ path: screenshot, animations: 'disabled' });
        await testInfo.attach(state + '-focused', {
          path: screenshot,
          contentType: 'image/png',
        });
        const results = await new AxeBuilder({ page })
          .options({ preload: { assets: ['media'] } })
          .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
          .analyze();
        await testInfo.attach(state + '-axe', {
          body: JSON.stringify({ violations: results.violations, incomplete: results.incomplete }),
          contentType: 'application/json',
        });
        expect
          .soft(
            results.violations.map((v) => v.id),
            state
          )
          .toEqual([]);
      }
      await page.keyboard.press('Space');
      await expect(detail).toBeHidden();
      await expect(toggle).toBeFocused();
      await page.keyboard.press('Shift+Tab');
      await expect(review).toBeFocused();
      await page.keyboard.press('Enter');
      await expect(page).toHaveURL(origin + target + '/' + draft.id + '/review');
      await expect(page.getByText(draft.source_reference, { exact: true })).toBeVisible();
      expect(errors).toEqual([]);
    });
  }
}
