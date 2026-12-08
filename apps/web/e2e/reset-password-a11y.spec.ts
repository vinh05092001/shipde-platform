// FEAT-AUTH-04: /reset-password real Next.js application UI verification at 1440x900 and 390x844
// with Axe WCAG 2.1 A/AA, no-overflow checks, keyboard mutation, success, and expired server
// response on synthetic loopback routes only. Token values are never written to reports/screenshots.
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, type Route, type TestInfo, test } from '@playwright/test';

const WCAG_AA_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'];
const AUTH_API_PATTERN =
  /^http:\/\/(localhost|127\.0\.0\.1):3001\/auth\/(verify-reset-token|reset-password)$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);

const VIEWPORTS = [
  { name: 'desktop-1440x900', width: 1440, height: 900 },
  { name: 'mobile-390x844', width: 390, height: 844 },
] as const;

const buildSyntheticToken = (tag: string) => ['synthetic', 'reset', tag, 'fixture'].join('-');
const buildSyntheticPassword = (tag: string) => `ResetPass!${tag}9`;

test.use({ reducedMotion: 'reduce' });

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({
    status,
    contentType: 'application/json',
    headers: {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': '*',
      'access-control-allow-methods': 'POST, OPTIONS',
    },
    body: JSON.stringify(body),
  });

async function installLoopbackGuards(page: Page) {
  const unexpectedRequests: string[] = [];
  const pageErrors: string[] = [];

  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
      return;
    }
    if (!LOOPBACK_HOSTS.has(url.hostname)) {
      unexpectedRequests.push(`${url.origin}${url.pathname}`);
    }
  });

  await page.route('https://fonts.googleapis.com/**', (route) =>
    route.fulfill({ contentType: 'text/css', body: '' })
  );
  await page.route('https://fonts.gstatic.com/**', (route) =>
    route.fulfill({ status: 204, body: '' })
  );

  return { unexpectedRequests, pageErrors };
}

async function captureEvidence(
  page: Page,
  testInfo: TestInfo,
  label: string,
  forbiddenToken: string
) {
  await expect(page.locator('body')).not.toContainText(forbiddenToken);

  const results = await new AxeBuilder({ page })
    .options({ preload: { assets: ['media'] } })
    .withTags(WCAG_AA_TAGS)
    .analyze();
  // Attach only violations/incomplete (never results.url, which contains the query string).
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
  await page.screenshot({ path: screenshotPath, fullPage: true, animations: 'disabled' });
  await testInfo.attach(label, { path: screenshotPath, contentType: 'image/png' });
}

for (const viewport of VIEWPORTS) {
  test(
    `FEAT-AUTH-04 /reset-password: valid synthetic token, keyboard mutation, ` +
      `validation recovery, success, and Axe AA (${viewport.name})`,
    async ({ page }, testInfo) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const { unexpectedRequests, pageErrors } = await installLoopbackGuards(page);

      const token = buildSyntheticToken(`valid-${viewport.width}`);
      const weakPassword = 'weakpassword';
      const strongPassword = buildSyntheticPassword(`Strong${viewport.width}`);
      let verifyCount = 0;
      let resetCount = 0;

      await page.route(AUTH_API_PATTERN, async (route) => {
        const req = route.request();
        if (req.method() === 'OPTIONS') {
          await json(route, 204, {});
          return;
        }
        const path = new URL(req.url()).pathname;
        const body = (req.postDataJSON() ?? {}) as Record<string, unknown>;

        if (path === '/auth/verify-reset-token') {
          verifyCount += 1;
          expect(body.token === token).toBe(true);
          await json(route, 200, {
            data: { valid: true, identifier: 'u***@example.test', channel: 'email' },
          });
          return;
        }

        if (path === '/auth/reset-password') {
          resetCount += 1;
          expect(body.token === token).toBe(true);
          if (resetCount === 1) {
            await json(route, 400, {
              error: {
                code: 'VALIDATION_ERROR',
                message: 'Dữ liệu không hợp lệ',
                fields: [
                  {
                    field: 'password',
                    code: 'WEAK_PASSWORD',
                    message: 'Mật khẩu phải chứa ít nhất 1 chữ hoa và 1 số',
                  },
                ],
              },
            });
            return;
          }
          expect(body.password).toBe(strongPassword);
          expect(body.password_confirm).toBe(strongPassword);
          await json(route, 200, {
            data: {
              message:
                'Mật khẩu đã được đặt lại thành công. Tất cả phiên đăng nhập khác đã bị thu hồi.',
            },
          });
          return;
        }

        await json(route, 404, { error: { code: 'NOT_FOUND', message: 'Not mocked' } });
      });

      const response = await page.goto(`/reset-password?token=${encodeURIComponent(token)}`);
      expect(response?.ok(), `GET /reset-password returned ${response?.status()}`).toBeTruthy();

      const newPasswordInput = page.getByLabel('Mật khẩu mới', { exact: true });
      const confirmPasswordInput = page.getByLabel('Xác nhận mật khẩu', { exact: true });
      const toggleNewBtn = page.getByRole('button', { name: 'Hiện mật khẩu', exact: true });
      const toggleConfirmBtn = page.getByRole('button', {
        name: 'Hiện xác nhận mật khẩu',
        exact: true,
      });
      const submitButton = page.getByRole('button', { name: 'Đặt lại mật khẩu', exact: true });

      const main = page.getByRole('main');
      await expect(
        main.getByRole('heading', { level: 1, name: 'Đặt lại mật khẩu' })
      ).toBeInViewport();
      await expect(page.getByText('Tổng quan đối soát hôm nay', { exact: true })).toHaveCount(0);
      await expect(main.getByText('Ship Dễ', { exact: true })).toBeVisible();
      await expect(submitButton).toBeInViewport();
      await expect(newPasswordInput).toBeVisible();
      await expect(confirmPasswordInput).toBeVisible();
      await expect(submitButton).toBeDisabled();
      expect(verifyCount).toBe(1);

      await captureEvidence(page, testInfo, `reset-password-valid-${viewport.name}`, token);

      // Keyboard traversal and mutation: Tab across inputs/buttons and submit with Enter.
      await newPasswordInput.focus();
      await expect(newPasswordInput).toBeFocused();
      await page.keyboard.type(weakPassword);
      await page.keyboard.press('Tab');
      await expect(toggleNewBtn).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(confirmPasswordInput).toBeFocused();
      await page.keyboard.type(weakPassword);
      await page.keyboard.press('Tab');
      await expect(toggleConfirmBtn).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(submitButton).toBeFocused();
      await expect(submitButton).toBeEnabled();
      await page.keyboard.press('Enter');

      const errorAlert = page.locator('#reset-password-errors');
      await expect(errorAlert).toBeVisible();
      await expect(errorAlert).toHaveAttribute('role', 'alert');
      await expect(errorAlert).toContainText('Mật khẩu phải chứa ít nhất 1 chữ hoa và 1 số');
      await expect(newPasswordInput).toHaveAttribute('aria-invalid', 'true');
      await expect(newPasswordInput).toHaveAttribute('aria-describedby', 'reset-password-errors');

      await captureEvidence(page, testInfo, `reset-password-validation-${viewport.name}`, token);

      // Update to a compliant password by keyboard and submit with Enter.
      await newPasswordInput.fill(strongPassword);
      await expect(errorAlert).toHaveCount(0);
      await confirmPasswordInput.fill(strongPassword);
      await confirmPasswordInput.press('Enter');

      const status = page.getByRole('status');
      await expect(status).toBeVisible();
      await expect(status).toContainText('Đặt lại mật khẩu thành công');
      await expect(newPasswordInput).toHaveCount(0);
      expect(resetCount).toBe(2);

      await captureEvidence(page, testInfo, `reset-password-success-${viewport.name}`, token);
      expect(unexpectedRequests).toEqual([]);
      expect(pageErrors).toEqual([]);
    }
  );

  test(
    `FEAT-AUTH-04 /reset-password: expired server response on verify and submit ` +
      `with Axe AA (${viewport.name})`,
    async ({ page }, testInfo) => {
      await page.setViewportSize({ width: viewport.width, height: viewport.height });
      const { unexpectedRequests, pageErrors } = await installLoopbackGuards(page);

      const expiredVerifyToken = buildSyntheticToken(`expired-verify-${viewport.width}`);
      const expiredSubmitToken = buildSyntheticToken(`expired-submit-${viewport.width}`);
      const strongPassword = buildSyntheticPassword(`Expired${viewport.width}`);
      let mode: 'expire-verify' | 'expire-submit' = 'expire-verify';

      await page.route(AUTH_API_PATTERN, async (route) => {
        const req = route.request();
        if (req.method() === 'OPTIONS') {
          await json(route, 204, {});
          return;
        }
        const path = new URL(req.url()).pathname;

        if (path === '/auth/verify-reset-token') {
          if (mode === 'expire-verify') {
            await json(route, 400, {
              error: {
                code: 'TOKEN_EXPIRED',
                message: 'Liên kết đặt lại mật khẩu đã hết hạn (hiệu lực 1 giờ)',
              },
            });
            return;
          }
          await json(route, 200, {
            data: { valid: true, identifier: 'u***@example.test', channel: 'email' },
          });
          return;
        }

        if (path === '/auth/reset-password') {
          await json(route, 400, {
            error: {
              code: 'TOKEN_EXPIRED',
              message: 'Liên kết đặt lại mật khẩu đã hết hạn (hiệu lực 1 giờ)',
            },
          });
          return;
        }

        await json(route, 404, { error: { code: 'NOT_FOUND', message: 'Not mocked' } });
      });

      // 1) Expired server response during initial token verification.
      const verifyResponse = await page.goto(
        `/reset-password?token=${encodeURIComponent(expiredVerifyToken)}`
      );
      expect(
        verifyResponse?.ok(),
        `GET /reset-password returned ${verifyResponse?.status()}`
      ).toBeTruthy();

      const verifyAlert = page.getByRole('alert').filter({ hasText: 'Liên kết đã hết hạn' });
      await expect(verifyAlert).toBeVisible();
      await expect(verifyAlert).toContainText('Liên kết đã hết hạn');
      await expect(page.getByLabel('Mật khẩu mới', { exact: true })).toHaveCount(0);
      await expect(
        page.getByRole('button', { name: 'Quay lại đăng nhập', exact: true }).first()
      ).toBeVisible();

      await captureEvidence(
        page,
        testInfo,
        `reset-password-expired-verify-${viewport.name}`,
        expiredVerifyToken
      );

      // 2) Expired server response when submitting after initial verification succeeded.
      mode = 'expire-submit';
      const submitResponse = await page.goto(
        `/reset-password?token=${encodeURIComponent(expiredSubmitToken)}`
      );
      expect(
        submitResponse?.ok(),
        `GET /reset-password returned ${submitResponse?.status()}`
      ).toBeTruthy();

      const newPasswordInput = page.getByLabel('Mật khẩu mới', { exact: true });
      const confirmPasswordInput = page.getByLabel('Xác nhận mật khẩu', { exact: true });
      await expect(newPasswordInput).toBeVisible();
      await newPasswordInput.fill(strongPassword);
      await confirmPasswordInput.fill(strongPassword);
      await confirmPasswordInput.press('Enter');

      const submitAlert = page.getByRole('alert').filter({ hasText: 'Liên kết đã hết hạn' });
      await expect(submitAlert).toBeVisible();
      await expect(submitAlert).toContainText('Liên kết đã hết hạn');
      await expect(newPasswordInput).toHaveCount(0);

      await captureEvidence(
        page,
        testInfo,
        `reset-password-expired-submit-${viewport.name}`,
        expiredSubmitToken
      );
      expect(unexpectedRequests).toEqual([]);
      expect(pageErrors).toEqual([]);
    }
  );
}
