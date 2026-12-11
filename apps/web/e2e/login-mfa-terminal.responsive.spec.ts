import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route, type TestInfo } from '@playwright/test';

/**
 * FEAT-AUTH-05 web-only recovery (AC-AUTH-05-08, AC-AUTH-05-17). The auth API answers a spent
 * login challenge with HTTP 410 MFA_CHALLENGE_EXPIRED. The login screen must leave the dead
 * challenge, show localized terminal feedback on the existing sign-in state, move focus to it and
 * keep every recoverable failure (wrong code, rate limit, server error) on the challenge form.
 *
 * Stubbed transport only (page.route); synthetic credentials and placeholder tokens. At desktop
 * and phone width, driven by keyboard, with axe and a horizontal-overflow check on the new state.
 */
const API = /\/\/(localhost|127\.0\.0\.1):3001\/auth\//;
const ACCOUNT = 'owner@shipde.vn';
const PASSWORD = 'TestPassword123!';
const GOOD_CODE = '123456';
const GOOD_RECOVERY = 'AAAA-BBBB-CCCC-DDDD';

const USER = {
  id: 'b0000000-0000-0000-0000-0000000005e2',
  merchant_id: 'a0000000-0000-0000-0000-000000000001',
  email: ACCOUNT,
  phone: null,
  full_name: 'Chủ Shop Demo',
  role: 'OWNER',
  status: 'ACTIVE',
  email_verified_at: '2026-09-01T00:00:00.000Z',
  phone_verified_at: null,
  created_at: '2026-09-01T00:00:00.000Z',
  auth_assurance: 'MFA',
  mfa_verified_at: '2026-10-23T00:00:00.000Z',
};
const MERCHANT = {
  id: USER.merchant_id,
  name: 'Shop Demo',
  business_code: 'SHOP_DEMO_01',
  status: 'active',
  created_at: '2026-09-01T00:00:00.000Z',
};
// Structural placeholder (header.payload.signature) built at runtime; not a credential.
const FULL_TOKEN = [
  'e30',
  Buffer.from(
    JSON.stringify({
      scope: 'full',
      exp: 4_102_444_800,
      sid: '11111111-1111-4111-8111-111111111111',
    })
  ).toString('base64url'),
  'placeholder',
].join('.');

const EXPIRED = {
  status: 410,
  error: {
    code: 'MFA_CHALLENGE_EXPIRED',
    message: 'Mã thử thách xác thực đã hết hạn hoặc không hợp lệ. Vui lòng đăng nhập lại.',
  },
};
type Verdict = { status: number; error: Record<string, unknown> };

const json = (route: Route, status: number, body: unknown) =>
  route.fulfill({
    status,
    contentType: 'application/json',
    headers: {
      'access-control-allow-origin': route.request().headers().origin ?? 'http://127.0.0.1:3100',
      'access-control-allow-credentials': 'true',
      'access-control-allow-headers': 'authorization,content-type,x-shipde-session',
    },
    body: JSON.stringify(body),
  });

/**
 * A stateful fake of the auth API. Each login mints chal-<n>. `verdicts` answers the next
 * challenge/recovery verification calls in order; once it is empty, the newest challenge accepts
 * the good TOTP or recovery code and anything else is a recoverable 400.
 */
async function installFakeAuthApi(page: Page, verdicts: Verdict[] = []) {
  const seen = { logins: 0, verifies: [] as Array<{ path: string; challenge: unknown }> };
  await page.route(API, async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname;
    if (req.method() === 'OPTIONS') return json(route, 204, {});
    const body = (req.postDataJSON() ?? {}) as Record<string, unknown>;

    if (path === '/auth/login') {
      if (body.password !== PASSWORD) {
        return json(route, 401, {
          error: { code: 'INVALID_CREDENTIALS', message: 'Thông tin đăng nhập không đúng' },
        });
      }
      seen.logins += 1;
      return json(route, 200, {
        data: { status: 'MFA_REQUIRED', challenge_id: `chal-${seen.logins}`, expires_in: 300 },
        meta: { correlation_id: `c-login-${seen.logins}` },
      });
    }
    if (path === '/auth/mfa/challenge/verify' || path === '/auth/mfa/recovery/verify') {
      seen.verifies.push({ path, challenge: body.challenge_id });
      const verdict = verdicts.shift();
      if (verdict) return json(route, verdict.status, { error: verdict.error });
      const accepted =
        body.challenge_id === `chal-${seen.logins}` &&
        (body.code === GOOD_CODE || body.recovery_code === GOOD_RECOVERY);
      if (!accepted) {
        return json(route, 400, {
          error: { code: 'MFA_CODE_INVALID', message: 'Mã xác thực không chính xác.' },
        });
      }
      return json(route, 200, {
        data: {
          status: 'AUTHENTICATED',
          access_token: FULL_TOKEN,
          expires_in: 43200,
          user: USER,
          merchant: MERCHANT,
          recovery_codes_remaining: 9,
        },
        meta: { correlation_id: 'c-ok' },
      });
    }
    return json(route, 404, { error: { code: 'NOT_FOUND', message: `unmocked ${path}` } });
  });
  return seen;
}

async function expectNoAxeViolations(page: Page, testInfo: TestInfo, name: string) {
  const results = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  await testInfo.attach(`axe-${name}`, {
    body: JSON.stringify({ violations: results.violations }, null, 2),
    contentType: 'application/json',
  });
  const summary = results.violations.map(
    (v) =>
      `${v.id} (${v.impact}): ${v.nodes.length} node(s) — ${v.help} :: ${v.nodes.map((n) => n.html.slice(0, 160)).join(' | ')}`
  );
  expect(summary, `${name}\n${summary.join('\n')}`).toEqual([]);
}

async function shot(page: Page, testInfo: TestInfo, name: string) {
  const file = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: file, fullPage: true });
  await testInfo.attach(name, { path: file, contentType: 'image/png' });
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

const accountInput = (page: Page) => page.getByPlaceholder('email@cuahang.vn hoặc 09xx.xxx.xxx');
const passwordInput = (page: Page) => page.getByPlaceholder('••••••••');

/** Password sign-in by keyboard: type, then Enter submits the form. */
async function signIn(page: Page, password = PASSWORD) {
  await accountInput(page).fill(ACCOUNT);
  await passwordInput(page).fill(password);
  await passwordInput(page).press('Enter');
}

async function openChallenge(page: Page) {
  await page.goto('/');
  await signIn(page);
  await expect(page.getByTestId('mfa-challenge-form')).toBeVisible();
  await expect(page.locator('#mfa-totp-code')).toBeFocused();
}

async function openRecovery(page: Page) {
  await openChallenge(page);
  await page.getByRole('button', { name: 'Dùng mã dự phòng' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('mfa-recovery-form')).toBeVisible();
  await expect(page.locator('#mfa-recovery-code')).toBeFocused();
}

/** The terminal state: back on sign-in, localized notice focused, no secrets kept. */
async function expectTerminalSignInState(page: Page, testInfo: TestInfo, name: string) {
  const notice = page.getByTestId('login-mfa-expired');
  await expect(notice).toBeVisible();
  await expect(notice).toHaveAttribute('role', 'alert');
  await expect(notice).toContainText('Phiên xác thực hai yếu tố đã hết hạn');
  await expect(notice).toContainText('Chưa có phiên đăng nhập nào được tạo');
  await expect(notice).toBeFocused();

  await expect(page.getByTestId('mfa-challenge-form')).toHaveCount(0);
  await expect(page.getByTestId('mfa-recovery-form')).toHaveCount(0);
  await expect(page.getByTestId('login-error')).toHaveCount(0);
  // The server's text is never shown; the account is kept, the password is not.
  await expect(page.getByText('Mã thử thách xác thực đã hết hạn hoặc không hợp lệ')).toHaveCount(0);
  await expect(accountInput(page)).toHaveValue(ACCOUNT);
  await expect(passwordInput(page)).toHaveValue('');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();

  // Keyboard: the next Tab stop is the account field of the sign-in form.
  await page.keyboard.press('Tab');
  await expect(accountInput(page)).toBeFocused();

  await expectNoHorizontalOverflow(page);
  await expectNoAxeViolations(page, testInfo, name);
  await shot(page, testInfo, name);
}

for (const viewport of [
  { name: 'desktop-1440', width: 1440, height: 900 },
  { name: 'phone-390', width: 390, height: 844 },
]) {
  test.describe(`FEAT-AUTH-05 terminal MFA challenge @ ${viewport.name}`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test('410 MFA_CHALLENGE_EXPIRED on the TOTP step returns to sign-in, then a new challenge succeeds', async ({
      page,
    }, testInfo) => {
      const seen = await installFakeAuthApi(page, [EXPIRED]);
      await openChallenge(page);

      await page.locator('#mfa-totp-code').fill(GOOD_CODE);
      await page.locator('#mfa-totp-code').press('Enter');
      await expectTerminalSignInState(page, testInfo, `${viewport.name}-totp-expired`);
      expect(seen.verifies).toEqual([{ path: '/auth/mfa/challenge/verify', challenge: 'chal-1' }]);

      // Safe restart: a fresh primary sign-in gets a new challenge and completes.
      await passwordInput(page).fill(PASSWORD);
      await passwordInput(page).press('Enter');
      await expect(page.getByTestId('login-mfa-expired')).toHaveCount(0);
      await expect(page.getByTestId('mfa-challenge-form')).toBeVisible();
      await page.locator('#mfa-totp-code').fill(GOOD_CODE);
      await page.locator('#mfa-totp-code').press('Enter');
      await expect(page.getByTestId('mfa-challenge-form')).toBeHidden();
      expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
      expect(await page.evaluate(() => localStorage.getItem('shipde_session_ref'))).toMatch(
        /^cookie-session\./
      );
      expect(seen.verifies.at(-1)).toEqual({
        path: '/auth/mfa/challenge/verify',
        challenge: 'chal-2',
      });
    });

    test('410 MFA_CHALLENGE_EXPIRED on the recovery step returns to the same sign-in state', async ({
      page,
    }, testInfo) => {
      const seen = await installFakeAuthApi(page, [EXPIRED]);
      await openRecovery(page);

      await page.locator('#mfa-recovery-code').fill(GOOD_RECOVERY);
      await page.locator('#mfa-recovery-code').press('Enter');
      await expectTerminalSignInState(page, testInfo, `${viewport.name}-recovery-expired`);
      expect(seen.verifies).toEqual([{ path: '/auth/mfa/recovery/verify', challenge: 'chal-1' }]);
    });

    test('recoverable failures keep the challenge form, its input state and a usable retry', async ({
      page,
    }, testInfo) => {
      const seen = await installFakeAuthApi(page, [
        {
          status: 429,
          error: { code: 'RATE_LIMITED', message: 'Bạn đã thử quá nhiều lần.', retry_after: 90 },
        },
        {
          status: 503,
          error: { code: 'SERVICE_UNAVAILABLE', message: 'Máy chủ đang bận, thử lại sau.' },
        },
      ]);
      await openChallenge(page);
      const totp = page.locator('#mfa-totp-code');

      // Rate limited: retry hint, still on the challenge form.
      await totp.fill(GOOD_CODE);
      await totp.press('Enter');
      await expect(page.getByTestId('login-error')).toContainText('thử lại sau 2 phút');
      await expect(page.getByTestId('mfa-challenge-form')).toBeVisible();
      await expect(page.getByTestId('login-mfa-expired')).toHaveCount(0);

      // Server error: still recoverable on the same challenge.
      await totp.fill(GOOD_CODE);
      await totp.press('Enter');
      await expect(page.getByTestId('mfa-challenge-form')).toBeVisible();
      await expect(page.getByTestId('login-mfa-expired')).toHaveCount(0);

      // Wrong code: field error on the code input, same challenge.
      await totp.fill('000000');
      await totp.press('Enter');
      await expect(
        page.getByRole('alert').filter({ hasText: 'Mã xác thực không chính xác' })
      ).toBeVisible();
      await expect(page.getByTestId('mfa-challenge-form')).toBeVisible();
      await expect(page.getByTestId('login-mfa-expired')).toHaveCount(0);
      await expectNoHorizontalOverflow(page);
      await shot(page, testInfo, `${viewport.name}-recoverable-wrong-code`);

      // The same challenge still accepts the right code: nothing was abandoned.
      await totp.fill(GOOD_CODE);
      await totp.press('Enter');
      await expect(page.getByTestId('mfa-challenge-form')).toBeHidden();
      expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
      expect(await page.evaluate(() => localStorage.getItem('shipde_session_ref'))).toMatch(
        /^cookie-session\./
      );
      expect(new Set(seen.verifies.map((v) => v.challenge))).toEqual(new Set(['chal-1']));
      expect(seen.logins).toBe(1);
    });
  });
}
