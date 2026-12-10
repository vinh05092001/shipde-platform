// FEAT-USR-01: /invite/accept production-route accessibility (WCAG 2.1 A/AA),
// responsive 1440x900 & 390x844 screenshot/no-overflow evidence, keyboard validation,
// normal activation request, and visible refusal checks with synthetic data.
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, type TestInfo, test } from '@playwright/test';

const STORE_ID = '11111111-1111-4111-8111-111111111111';
const WAREHOUSE_ID = '22222222-2222-4222-8222-222222222222';

const WCAG_AA_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];

const VIEWPORTS = [
  { name: 'desktop-1440x900', width: 1440, height: 900 },
  { name: 'mobile-390x844', width: 390, height: 844 },
] as const;

async function blockExternalFonts(page: Page) {
  await page.route('https://fonts.googleapis.com/**', (route) =>
    route.fulfill({ contentType: 'text/css', body: '' })
  );
}

async function captureEvidence(page: Page, testInfo: TestInfo, label: string) {
  const results = await new AxeBuilder({ page }).withTags(WCAG_AA_TAGS).analyze();
  await testInfo.attach(`axe-${label}`, {
    body: JSON.stringify(
      { violations: results.violations, incomplete: results.incomplete },
      null,
      2
    ),
    contentType: 'application/json',
  });
  const summary = results.violations.map(
    (v) => `${v.id} (${v.impact}): ${v.nodes.length} node(s) — ${v.help}`
  );
  expect(summary, `${label} WCAG 2.1 A/AA violations:\n${summary.join('\n')}`).toEqual([]);

  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow, `${label} must not overflow horizontally`).toBeLessThanOrEqual(0);

  const screenshotPath = testInfo.outputPath(`${label}.png`);
  await page.screenshot({ path: screenshotPath, fullPage: true });
  await testInfo.attach(label, { path: screenshotPath, contentType: 'image/png' });
}

for (const viewport of VIEWPORTS) {
  test(
    `FEAT-USR-01 /invite/accept: keyboard validation, error dismissal, normal request, ` +
      `and Axe AA evidence (${viewport.name})`,
    async ({ page }, testInfo) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await blockExternalFonts(page);

      const verifyRequests: Array<{
        body: Record<string, unknown>;
        authHeader: string | undefined;
      }> = [];
      const acceptRequests: Array<{
        body: Record<string, unknown>;
        authHeader: string | undefined;
      }> = [];
      let acceptMode: 'server-error' | 'success' = 'server-error';

      await page.route('**/api/v1/invitations/verify', async (route) => {
        const request = route.request();
        verifyRequests.push({
          body: request.postDataJSON() as Record<string, unknown>,
          authHeader: request.headers().authorization,
        });
        await route.fulfill({
          json: {
            data: {
              valid: true,
              tenant_name: 'Cửa hàng mẫu',
              role: 'WAREHOUSE',
              identifier: 't***',
              store_scopes: [STORE_ID],
              warehouse_scopes: [WAREHOUSE_ID],
            },
          },
        });
      });

      await page.route('**/api/v1/invitations/accept', async (route) => {
        const request = route.request();
        acceptRequests.push({
          body: request.postDataJSON() as Record<string, unknown>,
          authHeader: request.headers().authorization,
        });
        if (acceptMode === 'server-error') {
          await route.fulfill({ status: 500, json: { error: { message: 'Vui lòng thử lại.' } } });
          return;
        }
        await route.fulfill({ json: { data: { status: 'ACTIVE' } } });
      });

      const response = await page.goto('/invite/accept#token=local-fixture');
      expect(response?.ok(), `GET /invite/accept returned ${response?.status()}`).toBeTruthy();

      await expect(page.getByText('Tối thiểu 8 ký tự', { exact: false })).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: 'Nhận lời mời' })).toHaveCount(1);
      const overview = page.getByRole('region', { name: 'Thông tin lời mời' });
      await expect(overview.getByText('Cửa hàng mẫu', { exact: true })).toBeVisible();
      await expect(overview.getByText('t***', { exact: true })).toBeVisible();
      await expect(overview.getByText('Kho hàng', { exact: true })).toBeVisible();
      await expect(page.getByRole('group', { name: 'Chi nhánh được cấp quyền: 1' })).toBeVisible();
      await expect(page.getByRole('group', { name: 'Kho hàng được cấp quyền: 1' })).toBeVisible();
      for (const raw of [STORE_ID, WAREHOUSE_ID, 'WAREHOUSE', 'local-fixture']) {
        await expect(page.locator('main')).not.toContainText(raw);
      }

      // Preserve AC-USR-01-18 / BR-INV-02: strip hash token from URL and send only in POST body.
      await expect(page).toHaveURL(/\/invite\/accept$/);
      expect(verifyRequests).toHaveLength(1);
      expect(verifyRequests[0]).toEqual({
        body: { token: 'local-fixture' },
        authHeader: undefined,
      });

      await captureEvidence(page, testInfo, `invite-form-${viewport.name}`);

      // Keyboard traversal and empty-form validation: Tab across controls and submit with Enter.
      const nameInput = page.locator('#accept-name');
      const passwordInput = page.locator('#accept-password');
      const togglePasswordButton = page.getByRole('button', { name: 'Hiển thị mật khẩu' });
      const confirmInput = page.locator('#accept-password-confirm');
      const activateButton = page.getByRole('button', { name: 'Kích hoạt tài khoản' });

      await nameInput.focus();
      await expect(nameInput).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(passwordInput).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(togglePasswordButton).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(confirmInput).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(activateButton).toBeFocused();
      await page.keyboard.press('Enter');

      await expect(page.getByText('Nhập họ tên của bạn.', { exact: true })).toBeVisible();
      await expect(
        page.getByText('Mật khẩu chưa đạt đủ các điều kiện bên dưới.', { exact: true })
      ).toBeVisible();
      await expect.soft(nameInput).toBeFocused();
      await expect(nameInput).toHaveAccessibleDescription('Nhập họ tên của bạn.');
      expect(acceptRequests).toHaveLength(0);

      await captureEvidence(page, testInfo, `invite-validation-${viewport.name}`);

      // Keyboard mismatch validation before valid submission.
      const credential = `Local!${crypto.randomUUID()}0`;
      await nameInput.fill('Người dùng mẫu');
      await passwordInput.fill(credential);
      await confirmInput.fill(`${credential}x`);
      await confirmInput.press('Enter');
      await expect(
        page.getByText('Hai mật khẩu chưa khớp. Nhập lại ô này.', { exact: true })
      ).toBeVisible();
      expect(acceptRequests).toHaveLength(0);

      // Server error keeps form input intact and alert can be dismissed by accessible name.
      await confirmInput.fill(credential);
      await activateButton.click();
      const submitAlert = page.getByRole('alert').filter({ hasText: 'Vui lòng thử lại.' });
      await expect.soft(submitAlert).toBeFocused();
      await expect(nameInput).toHaveValue('Người dùng mẫu');
      await page.getByRole('button', { name: 'Đóng thông báo lỗi', exact: true }).click();
      await expect(page.getByText('Vui lòng thử lại.', { exact: true })).toHaveCount(0);

      // Normal acceptance succeeds and routes to login without forging a client session token.
      acceptMode = 'success';
      await activateButton.click();
      await expect(page.getByRole('heading', { level: 1, name: 'Đã kích hoạt' })).toBeVisible();
      await expect(page.getByRole('link', { name: 'Đăng nhập' })).toBeVisible();
      expect(acceptRequests).toHaveLength(2);
      expect(acceptRequests[1]).toEqual({
        body: {
          token: 'local-fixture',
          full_name: 'Người dùng mẫu',
          password: credential,
          password_confirm: credential,
        },
        authHeader: undefined,
      });
      expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();

      await captureEvidence(page, testInfo, `invite-success-${viewport.name}`);
    }
  );

  test(
    `FEAT-USR-01 /invite/accept: visible refusal for invalid and query-only token ` +
      `with Axe AA evidence (${viewport.name})`,
    async ({ page }, testInfo) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      await blockExternalFonts(page);

      const verifyPayloads: Array<Record<string, unknown>> = [];
      await page.route('**/api/v1/invitations/verify', async (route) => {
        verifyPayloads.push(route.request().postDataJSON() as Record<string, unknown>);
        await route.fulfill({
          status: 404,
          json: {
            error: {
              code: 'INVITATION_NOT_FOUND',
              message: 'Liên kết lời mời không hợp lệ hoặc đã hết hạn.',
            },
          },
        });
      });

      const response = await page.goto('/invite/accept#token=expired-fixture');
      expect(response?.ok(), `GET /invite/accept returned ${response?.status()}`).toBeTruthy();

      await expect(page.getByRole('heading', { name: 'Lời mời không hợp lệ' })).toBeVisible();
      await expect(
        page.getByText('Liên kết lời mời không hợp lệ hoặc đã hết hạn.', { exact: true })
      ).toBeVisible();
      await expect(page.locator('#accept-name')).toHaveCount(0);
      await expect(page).toHaveURL(/\/invite\/accept$/);
      expect(verifyPayloads).toEqual([{ token: 'expired-fixture' }]);

      await captureEvidence(page, testInfo, `invite-refusal-expired-${viewport.name}`);

      // Retry re-submits the preserved in-memory token without leaking it back into the URL.
      await page.getByRole('button', { name: 'Thử lại', exact: true }).click();
      await expect.poll(() => verifyPayloads.length).toBe(2);
      expect(verifyPayloads[1]).toEqual({ token: 'expired-fixture' });

      // Query-string tokens are refused client-side without invoking verify (BR-INV-02).
      const queryResponse = await page.goto('/invite/accept?token=query-token-ignored');
      expect(
        queryResponse?.ok(),
        `GET /invite/accept?token=... returned ${queryResponse?.status()}`
      ).toBeTruthy();
      await expect(page.getByRole('heading', { name: 'Lời mời không hợp lệ' })).toBeVisible();
      await expect(page.getByText('Liên kết thiếu mã mời.', { exact: false })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Thử lại', exact: true })).toHaveCount(0);
      await expect(page.getByRole('link', { name: 'Về đăng nhập' })).toBeVisible();
      expect(verifyPayloads).toHaveLength(2);

      await captureEvidence(page, testInfo, `invite-refusal-missing-${viewport.name}`);
    }
  );
}
