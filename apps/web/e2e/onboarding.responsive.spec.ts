import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type TestInfo } from '@playwright/test';

// FEAT-ONB-01 production-route verification against built Next.js /onboarding + AppShell CSS.
// Uses synthetic API responses matching deployed onboarding contracts without emulating manual
// TEST_ORDER completion or wiring real serviceability/quote providers.

type StepStatus = 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'SKIPPED' | 'BLOCKED';

interface SyntheticStep {
  id:
    | 'SHOP_PROFILE'
    | 'WAREHOUSE'
    | 'INVITE_USERS'
    | 'CARRIER_ACCOUNT'
    | 'OPERATING_DEFAULTS'
    | 'TEST_ORDER';
  order: number;
  title: string;
  description: string;
  required: boolean;
  status: StepStatus;
  is_blocking: boolean;
  blocking_reasons: string[];
  completed_at: string | null;
}

interface SyntheticOnboardingState {
  merchant_id: string;
  status: 'IN_PROGRESS' | 'COMPLETED' | 'DISMISSED';
  current_step: SyntheticStep['id'];
  progress_percentage: number;
  completed_count: number;
  total_required_steps: number;
  completed_required_steps: number;
  completed_at: string | null;
  updated_at: string;
  can_edit: boolean;
  steps: SyntheticStep[];
}

function makeInProgressState(canEdit = true): SyntheticOnboardingState {
  return {
    merchant_id: 'merchant-onb-01',
    status: 'IN_PROGRESS',
    current_step: 'WAREHOUSE',
    progress_percentage: 25,
    completed_count: 1,
    total_required_steps: 4,
    completed_required_steps: 1,
    completed_at: null,
    updated_at: '2026-12-06T12:00:00.000Z',
    can_edit: canEdit,
    steps: [
      {
        id: 'SHOP_PROFILE',
        order: 1,
        title: 'Hồ sơ Cửa hàng & Pháp lý',
        description:
          'Cấu hình tên thương hiệu, tên pháp nhân, mã số thuế và thông tin thanh toán mặc định.',
        required: true,
        status: 'COMPLETED',
        is_blocking: false,
        blocking_reasons: [],
        completed_at: '2026-12-06T11:00:00.000Z',
      },
      {
        id: 'WAREHOUSE',
        order: 2,
        title: 'Kho hàng đầu tiên',
        description: 'Thiết lập địa chỉ lấy hàng và trả hàng chính cho các đơn vận chuyển.',
        required: true,
        status: 'IN_PROGRESS',
        is_blocking: false,
        blocking_reasons: [],
        completed_at: null,
      },
      {
        id: 'INVITE_USERS',
        order: 3,
        title: 'Mời thành viên & Phân quyền',
        description:
          'Mời nhân viên vận hành, kế toán hoặc thủ kho vào hệ thống và phân quyền phạm vi.',
        required: false,
        status: 'PENDING',
        is_blocking: false,
        blocking_reasons: [],
        completed_at: null,
      },
      {
        id: 'CARRIER_ACCOUNT',
        order: 4,
        title: 'Kết nối Hãng vận chuyển',
        description:
          'Kết nối tài khoản nhà vận chuyển (GHN, GHTK, Viettel Post, v.v.) và kiểm tra kết nối dịch vụ.',
        required: true,
        status: 'PENDING',
        is_blocking: false,
        blocking_reasons: [],
        completed_at: null,
      },
      {
        id: 'OPERATING_DEFAULTS',
        order: 5,
        title: 'Cấu hình Vận hành Mặc định',
        description: 'Thiết lập người trả cước mặc định, đơn vị đo lường và cài đặt thông báo.',
        required: false,
        status: 'PENDING',
        is_blocking: false,
        blocking_reasons: [],
        completed_at: null,
      },
      {
        id: 'TEST_ORDER',
        order: 6,
        title: 'Tạo đơn thử nghiệm & Kiểm tra cước',
        description:
          'Kiểm tra khả năng phục vụ tuyến đường, tra cứu bảng giá cước và tạo vận đơn thử nghiệm an toàn.',
        required: true,
        status: 'BLOCKED',
        is_blocking: true,
        blocking_reasons: [
          'Cần hoàn thành bước "Kho hàng đầu tiên" trước khi thực hiện bước này',
          'Cần hoàn thành bước "Kết nối Hãng vận chuyển" trước khi thực hiện bước này',
        ],
        completed_at: null,
      },
    ],
  };
}

function makeResetState(): SyntheticOnboardingState {
  const base = makeInProgressState(true);
  return {
    ...base,
    current_step: 'SHOP_PROFILE',
    progress_percentage: 0,
    completed_count: 0,
    completed_required_steps: 0,
    steps: base.steps.map((step) => {
      if (step.id === 'SHOP_PROFILE') {
        return { ...step, status: 'IN_PROGRESS', completed_at: null };
      }
      if (step.id === 'WAREHOUSE' || step.id === 'CARRIER_ACCOUNT') {
        return {
          ...step,
          status: 'BLOCKED',
          is_blocking: true,
          blocking_reasons: [
            'Cần hoàn thành bước "Hồ sơ Cửa hàng & Pháp lý" trước khi thực hiện bước này',
          ],
          completed_at: null,
        };
      }
      return step;
    }),
  };
}

function makeServerCompletedState(): SyntheticOnboardingState {
  const base = makeInProgressState(true);
  return {
    ...base,
    status: 'COMPLETED',
    current_step: 'TEST_ORDER',
    progress_percentage: 100,
    completed_count: 6,
    completed_required_steps: 4,
    completed_at: '2026-12-06T12:30:00.000Z',
    steps: base.steps.map((step) => ({
      ...step,
      status: 'COMPLETED',
      is_blocking: false,
      blocking_reasons: [],
      completed_at: '2026-12-06T12:30:00.000Z',
    })),
  };
}

async function seedAuthSession(page: Page) {
  await page.addInitScript(() => {
    const exp = Math.floor(Date.now() / 1000) + 3600;
    localStorage.setItem('shipde_token', `e30.${btoa(JSON.stringify({ exp }))}.fixture`);
    localStorage.setItem(
      'shipde_user',
      JSON.stringify({ id: 'onb-owner-1', role: 'OWNER', full_name: 'Chủ cửa hàng Minh Anh' })
    );
    localStorage.setItem(
      'shipde_merchant',
      JSON.stringify({ id: 'merchant-onb-01', name: 'Cửa hàng Minh Anh' })
    );
  });
}

async function runAxeAndAttach(page: Page, info: TestInfo, label: string, width: number) {
  const path = info.outputPath(`${label}-${width}.png`);
  await page.screenshot({ path, fullPage: true });
  await info.attach(`${label}-${width}`, { path, contentType: 'image/png' });
  const results = await new AxeBuilder({ page })
    .options({ preload: { assets: ['media'] } })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  const summary = results.violations.map(
    (v) => `${v.id} (${v.impact}): ${v.nodes.map((node) => node.target.join(' ')).join(', ')}`
  );
  expect(summary, `${label} @ ${width}px\n${summary.join('\n')}`).toEqual([]);
}

for (const viewport of [
  { width: 1440, height: 900 },
  { width: 390, height: 844 },
]) {
  test(`FEAT-ONB-01 /onboarding keyboard, mutations, Vietnamese copy, and Axe AA at ${viewport.width}x${viewport.height}`, async ({
    page,
  }, info) => {
    test.setTimeout(60_000);
    await page.setViewportSize(viewport);
    await seedAuthSession(page);

    const problems: string[] = [];
    const mutations: string[] = [];
    let currentState = makeInProgressState(true);
    let returnForbiddenOnGet = false;

    page.on('pageerror', (err) => problems.push(err.message));
    page.on('console', (msg) => {
      if (
        msg.type() === 'error' &&
        !(
          returnForbiddenOnGet &&
          msg.location().url.includes('/api/v1/onboarding') &&
          msg.text().includes('403')
        )
      ) {
        problems.push(msg.text());
      }
    });

    await page.route('https://fonts.googleapis.com/**', (route) =>
      route.fulfill({ contentType: 'text/css', body: '' })
    );

    await page.route('**/api/v1/**', async (route) => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      const headers = {
        'access-control-allow-origin': new URL(page.url()).origin,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'authorization, content-type',
      };

      if (request.method() === 'OPTIONS') {
        return route.fulfill({ status: 204, headers });
      }

      if (request.method() === 'GET') {
        if (path === '/api/v1/me') {
          return route.fulfill({
            headers,
            // A system OWNER has no custom role: the shell reads its grants from the OWNER role.
            json: { data: { id: 'onb-owner-1', role: 'OWNER', custom_role_id: null } },
          });
        }
        if (path === '/api/v1/roles') {
          return route.fulfill({
            headers,
            json: {
              data: {
                roles: [
                  {
                    id: 'onb-role',
                    code: 'OWNER',
                    is_system: true,
                    permissions: [{ code: 'iam:shop_config' }, { code: 'iam:shop_view' }],
                  },
                ],
              },
            },
          });
        }
        if (path === '/api/v1/onboarding') {
          if (returnForbiddenOnGet) {
            return route.fulfill({
              status: 403,
              headers,
              json: {
                success: false,
                error: { code: 'FORBIDDEN', message: 'Forbidden' },
              },
            });
          }
          return route.fulfill({
            headers,
            json: { success: true, data: currentState, meta: { correlation_id: 'onb-e2e-get' } },
          });
        }
      }

      if (request.method() === 'POST') {
        if (path === '/api/v1/onboarding/steps/WAREHOUSE/complete') {
          const payload = request.postDataJSON() as { data?: Record<string, string> };
          expect(payload?.data).toEqual({
            name: 'Kho Tân Bình',
            phone: '0901234567',
            address: '128 Nguyễn Trãi, Phường 3, Quận 5',
            city: 'Hồ Chí Minh',
            district: 'Quận 5',
          });
          mutations.push('complete:WAREHOUSE');
          currentState = {
            ...currentState,
            current_step: 'CARRIER_ACCOUNT',
            progress_percentage: 50,
            completed_count: 2,
            completed_required_steps: 2,
            steps: currentState.steps.map((s) => {
              if (s.id === 'WAREHOUSE') {
                return { ...s, status: 'COMPLETED', completed_at: '2026-12-06T12:05:00.000Z' };
              }
              if (s.id === 'CARRIER_ACCOUNT') {
                return { ...s, status: 'IN_PROGRESS' };
              }
              if (s.id === 'TEST_ORDER') {
                return {
                  ...s,
                  blocking_reasons: [
                    'Cần hoàn thành bước "Kết nối Hãng vận chuyển" trước khi thực hiện bước này',
                  ],
                };
              }
              return s;
            }),
          };
          return route.fulfill({
            headers,
            json: { success: true, data: currentState, meta: { correlation_id: 'onb-e2e-wh' } },
          });
        }

        if (path === '/api/v1/onboarding/steps/INVITE_USERS/skip') {
          mutations.push('skip:INVITE_USERS');
          currentState = {
            ...currentState,
            steps: currentState.steps.map((s) =>
              s.id === 'INVITE_USERS' ? { ...s, status: 'SKIPPED' } : s
            ),
          };
          return route.fulfill({
            headers,
            json: { success: true, data: currentState, meta: { correlation_id: 'onb-e2e-skip' } },
          });
        }

        if (path === '/api/v1/onboarding/reset') {
          mutations.push('reset');
          currentState = makeResetState();
          return route.fulfill({
            headers,
            json: { success: true, data: currentState, meta: { correlation_id: 'onb-e2e-reset' } },
          });
        }

        if (path === '/api/v1/onboarding/dismiss') {
          mutations.push('dismiss');
          currentState = {
            ...currentState,
            status: 'DISMISSED',
          };
          return route.fulfill({
            headers,
            json: {
              success: true,
              data: currentState,
              meta: { correlation_id: 'onb-e2e-dismiss' },
            },
          });
        }
      }

      problems.push(`Unexpected API request: ${request.method()} ${path}`);
      return route.abort();
    });

    await page.goto('/onboarding');
    const shell = page.locator('#shell-content');
    await expect(page.getByRole('heading', { level: 1, name: 'Thiết lập shop' })).toBeVisible();
    await expect(shell.getByRole('heading', { level: 1 })).toHaveCount(1);
    await expect(page.getByTestId('onboarding-container')).toBeVisible();

    // Vietnamese copy check: no leaked screen/AC codes or English parentheticals
    const bodyText = await page.getByTestId('onboarding-container').innerText();
    for (const leaked of ['SCR-ONB-01', 'SCR-CAR-01', 'SCR-ORD-02', 'AC-ONB-01', '(Onboarding)']) {
      expect(bodyText).not.toContain(leaked);
    }

    await expect(page.getByTestId('step-card-CARRIER_ACCOUNT').getByRole('link')).toHaveAttribute(
      'href',
      '/settings/carriers'
    );
    // Warehouse is still missing, so the single first-order CTA is present but disabled.
    await expect(page.getByTestId('first-order-cta')).toBeDisabled();
    await expect(page.getByTestId('step-card-TEST_ORDER')).toContainText('Chờ điều kiện');
    // Never emulate manual TEST_ORDER completion
    await expect(page.getByTestId('complete-step-TEST_ORDER')).toHaveCount(0);
    await expect(page.getByRole('link', { name: 'Đi đến Tạo đơn thử nghiệm' })).toHaveCount(0);
    const conditions = page.getByText('Xem điều kiện', { exact: true });
    await conditions.click();
    await expect(page.getByText(/Cần hoàn thành bước "Kho hàng đầu tiên"/)).toBeVisible();
    await conditions.click();

    // Zero horizontal overflow inside AppShell at both 1440px and 390px
    expect(await shell.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await runAxeAndAttach(page, info, 'onboarding-initial', viewport.width);

    // Keyboard: open inline warehouse form, validate empty submission, then submit valid payload
    const toggleWhBtn = page.getByTestId('toggle-warehouse-form');
    await toggleWhBtn.focus();
    await expect(toggleWhBtn).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('inline-warehouse-form')).toBeVisible();

    const submitWhBtn = page.getByRole('button', { name: 'Lưu kho' });
    await submitWhBtn.click();
    await expect(page.locator('#wh-name')).toBeFocused();
    await expect(page.locator('#wh-name')).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#wh-name-error')).toContainText('Tên kho phải có ít nhất 2 ký tự');
    await expect(page.locator('#wh-phone-error')).toContainText('Số điện thoại kho không đúng');
    await runAxeAndAttach(page, info, 'onboarding-warehouse-validation', viewport.width);

    // Keyboard Escape closes inline form and returns focus to toggle button
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('inline-warehouse-form')).toHaveCount(0);
    await expect(toggleWhBtn).toBeFocused();

    // Re-open, fill valid warehouse fields, and complete WAREHOUSE step
    await page.keyboard.press('Enter');
    await page.locator('#wh-name').fill('Kho Tân Bình');
    await page.locator('#wh-phone').fill('0901234567');
    await page.locator('#wh-address').fill('128 Nguyễn Trãi, Phường 3, Quận 5');
    await page.locator('#wh-city').fill('Hồ Chí Minh');
    await page.locator('#wh-district').fill('Quận 5');
    await submitWhBtn.click();

    await expect(page.getByTestId('onboarding-success-banner')).toContainText('Đã lưu kho.');
    await expect(
      page.getByRole('progressbar', { name: 'Tiến độ thiết lập ban đầu' })
    ).toHaveAttribute('aria-valuenow', '50');

    // Keyboard skip optional step INVITE_USERS
    await page.getByText('Thiết lập thêm', { exact: true }).click();
    const skipInviteBtn = page.getByTestId('skip-step-INVITE_USERS');
    await skipInviteBtn.focus();
    await expect(skipInviteBtn).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByTestId('onboarding-success-banner')).toContainText(
      'Đã bỏ qua mời thành viên.'
    );
    await expect(page.getByTestId('step-card-INVITE_USERS')).toContainText('Đã bỏ qua');

    // Keyboard Reset Confirmation modal: open via Enter, Tab trap, Escape restores focus, then confirm
    const resetTrigger = page.getByRole('button', { name: 'Đặt lại tiến độ' });
    await resetTrigger.focus();
    await page.keyboard.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Đặt lại tiến độ?' });
    await expect(dialog).toBeVisible();
    await expect(page.locator('html')).toHaveCSS('overflow-y', 'hidden');
    const cancelResetBtn = dialog.getByRole('button', { name: 'Hủy bỏ' });
    const confirmResetBtn = dialog.getByRole('button', { name: 'Đặt lại tiến độ' });
    await expect(cancelResetBtn).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(confirmResetBtn).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(cancelResetBtn).toBeFocused();
    await runAxeAndAttach(page, info, 'onboarding-reset-modal', viewport.width);

    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(resetTrigger).toBeFocused();
    await expect(page.locator('html')).not.toHaveCSS('overflow-y', 'hidden');

    await page.keyboard.press('Enter');
    await dialog.getByRole('button', { name: 'Đặt lại tiến độ' }).click();
    await expect(page.getByTestId('onboarding-success-banner')).toContainText(
      'Đã đặt lại tiến độ.'
    );
    await expect(
      page.getByRole('progressbar', { name: 'Tiến độ thiết lập ban đầu' })
    ).toHaveAttribute('aria-valuenow', '0');

    // Server-reported COMPLETED state (not via manual TEST_ORDER completion) + dismiss mutation
    currentState = makeServerCompletedState();
    await page.getByRole('button', { name: 'Làm mới tiến trình thiết lập' }).click();
    await expect(page.getByTestId('onboarding-completed-banner')).toBeVisible();
    await expect(page.getByTestId('onboarding-completed-banner')).toContainText(
      'Sẵn sàng gửi hàng'
    );
    expect(await shell.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    await runAxeAndAttach(page, info, 'onboarding-completed', viewport.width);

    await page.getByRole('button', { name: 'Đóng hướng dẫn thiết lập' }).click();
    await expect(page.getByTestId('onboarding-completed-banner')).toHaveCount(0);
    await expect(page.getByTestId('onboarding-success-banner')).toContainText('Đã đóng hướng dẫn.');

    // Server-authoritative view-only state (can_edit: false)
    currentState = makeInProgressState(false);
    await page.getByRole('button', { name: 'Làm mới tiến trình thiết lập' }).click();
    await expect(page.getByTestId('onboarding-forbidden-banner')).toContainText('Chỉ xem tiến độ');
    await expect(page.getByTestId('onboarding-forbidden-banner')).not.toContainText('View-Only');
    await expect(page.getByTestId('onboarding-forbidden-banner')).toContainText(
      'Cần quyền chỉnh sửa thiết lập cửa hàng'
    );
    await expect(page.getByTestId('onboarding-forbidden-banner')).not.toContainText(
      'iam:shop_config'
    );
    await expect(page.getByTestId('skip-step-INVITE_USERS')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Đặt lại tiến độ' })).toHaveCount(0);
    await runAxeAndAttach(page, info, 'onboarding-view-only', viewport.width);

    // 403 error banner and retry recovery
    returnForbiddenOnGet = true;
    await page.reload();
    await expect(page.getByTestId('onboarding-error-banner')).toContainText(
      'Bạn không có quyền truy cập quy trình thiết lập của cửa hàng.'
    );
    await runAxeAndAttach(page, info, 'onboarding-403-error', viewport.width);

    returnForbiddenOnGet = false;
    currentState = makeInProgressState(true);
    await page.getByRole('button', { name: 'Thử lại tải dữ liệu' }).click();
    // With the owner's grants the shell menu also lists "Hồ sơ shop"; the step card is the target.
    await expect(
      page.getByTestId('onboarding-container').getByText('Hồ sơ shop', { exact: true })
    ).toBeVisible();

    expect(mutations).toEqual(['complete:WAREHOUSE', 'skip:INVITE_USERS', 'reset', 'dismiss']);
    expect(problems).toEqual([]);
  });
}
