import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

// FEAT-ONB-01 Slice B2: OnboardingPage runs in Chromium against stubbed
// GET /api/v1/onboarding and POST /api/v1/onboarding/steps/:stepId/skip responses + WCAG 2.1 AA.
const ORIGIN = 'http://onboarding.test';
const ONBOARDING_URL = `${ORIGIN}/api/v1/onboarding`;

const INITIAL_STATE = {
  merchant_id: 'merchant-test-111',
  status: 'IN_PROGRESS',
  current_step: 'SHOP_PROFILE',
  progress_percentage: 25,
  completed_count: 1,
  total_required_steps: 4,
  completed_required_steps: 1,
  completed_at: null,
  updated_at: '2026-12-06T12:00:00.000Z',
  can_edit: true,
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
      status: 'BLOCKED',
      is_blocking: true,
      blocking_reasons: ['Cần hoàn thành bước "Kho hàng đầu tiên" trước khi thực hiện bước này'],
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
        'Cần hoàn thành bước "Kết nối Hãng vận chuyển" trước khi thực hiện bước này',
      ],
      completed_at: null,
    },
  ],
};

let script: string;

test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { AuthProvider } from './src/context/AuthContext';
      import OnboardingPage from './src/app/onboarding/page';
      window.mountOnboarding = () => createRoot(document.getElementById('root')).render(
        <AuthProvider><main><OnboardingPage /></main></AuthProvider>);`,
      resolveDir: resolve(process.cwd()),
      loader: 'tsx',
    },
    bundle: true,
    write: false,
    platform: 'browser',
    define: {
      'process.env': '{}',
      'process.env.NODE_ENV': '"test"',
      'process.env.NEXT_PUBLIC_API_URL': `"${ORIGIN}"`,
    },
    plugins: [
      {
        name: 'next-link-stub',
        setup(pluginBuild: {
          onResolve: (
            opts: { filter: RegExp },
            cb: () => { path: string; namespace: string }
          ) => void;
          onLoad: (
            opts: { filter: RegExp; namespace: string },
            cb: () => { contents: string; loader: string; resolveDir: string }
          ) => void;
        }) {
          pluginBuild.onResolve({ filter: /^next\/link$/ }, () => ({
            path: 'next/link',
            namespace: 'next-link-stub',
          }));
          pluginBuild.onLoad({ filter: /.*/, namespace: 'next-link-stub' }, () => ({
            contents: `import React from 'react';
              export default function Link({ href, children, ...props }) {
                return React.createElement('a', { href: typeof href === 'string' ? href : String(href), ...props }, children);
              }`,
            loader: 'jsx',
            resolveDir: resolve(process.cwd()),
          }));
        },
      },
    ],
    tsconfig: resolve('tsconfig.json'),
  });
  script = bundle.outputFiles[0].text;
});

test.beforeEach(async ({ page }) => {
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Thiết Lập Ban Đầu</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
});

test('hydrates onboarding checklist, skips optional step via POST, and passes axe WCAG 2.1 AA', async ({
  page,
}) => {
  let skipCalls = 0;

  await page.evaluate(() => {
    window.localStorage.setItem('shipde_token', 'test-onboarding-owner-token');
    window.localStorage.setItem(
      'shipde_user',
      JSON.stringify({
        id: 'user-owner-1',
        email: 'owner@gumac.vn',
        name: 'Owner Gumac',
        role: 'OWNER',
      })
    );
  });

  await page.route(ONBOARDING_URL, async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: INITIAL_STATE }),
    });
  });

  await page.route(`${ONBOARDING_URL}/steps/INVITE_USERS/skip`, async (route) => {
    skipCalls += 1;
    const updated = {
      ...INITIAL_STATE,
      steps: INITIAL_STATE.steps.map((s) =>
        s.id === 'INVITE_USERS' ? { ...s, status: 'SKIPPED' } : s
      ),
    };
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: updated }),
    });
  });

  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
    (window as unknown as { mountOnboarding: () => void }).mountOnboarding();
  });

  const checklist = page.getByRole('list', { name: 'Các bước gửi hàng' });
  await expect(checklist.getByRole('listitem')).toHaveCount(3);
  await expect(checklist.getByRole('heading')).toHaveText([
    'Hãng vận chuyển',
    'Kho lấy hàng',
    'Đơn đầu tiên',
  ]);
  await expect(checklist.getByRole('button', { name: 'Thêm kho' })).toBeEnabled();
  await page.getByText('Thiết lập thêm', { exact: true }).click();
  await expect(page.getByRole('link', { name: 'Mời thành viên' })).toBeVisible();

  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations).toEqual([]);

  const skipButton = page.getByTestId('skip-step-INVITE_USERS');
  await skipButton.click();
  await expect(page.getByTestId('step-card-INVITE_USERS')).toContainText('Đã bỏ qua');
  expect(skipCalls).toBe(1);
});

test('offers no bare "Hoàn thành" for evidence steps and shows the reason instead', async ({
  page,
}) => {
  const completes: string[] = [];
  const state = {
    ...INITIAL_STATE,
    steps: INITIAL_STATE.steps.map((s) =>
      s.id === 'CARRIER_ACCOUNT'
        ? { ...s, status: 'PENDING', is_blocking: false, blocking_reasons: [] }
        : s
    ),
  };

  await page.evaluate(() => {
    window.localStorage.setItem('shipde_token', 'test-onboarding-owner-token');
  });
  await page.route(ONBOARDING_URL, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: state }),
    })
  );
  await page.route(`${ONBOARDING_URL}/steps/*/complete`, (route) => {
    completes.push(route.request().url());
    return route.abort();
  });

  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
    (window as unknown as { mountOnboarding: () => void }).mountOnboarding();
  });

  for (const [id, reason] of [
    ['WAREHOUSE', 'Cần tạo kho hàng trước'],
    ['CARRIER_ACCOUNT', 'kiểm tra kết nối thành công trước'],
  ]) {
    // The server refuses a bare completion (#1384); the checklist never offers one.
    await expect(page.getByTestId(`complete-step-${id}`)).toHaveCount(0);
    await expect(page.getByTestId(`complete-reason-${id}`)).toContainText(reason);
  }
  await expect(page.getByTestId('toggle-warehouse-form')).toHaveAttribute(
    'aria-describedby',
    'complete-reason-WAREHOUSE'
  );
  await expect(page.getByTestId('complete-reason-OPERATING_DEFAULTS')).toHaveCount(0);
  expect(completes).toEqual([]);
});

test('renders 403 error banner and recovers on retry', async ({ page }) => {
  let attempts = 0;

  await page.evaluate(() => {
    window.localStorage.setItem('shipde_token', 'test-onboarding-owner-token');
  });

  await page.route(ONBOARDING_URL, async (route) => {
    attempts += 1;
    if (attempts === 1) {
      await route.fulfill({
        status: 403,
        contentType: 'application/json',
        body: JSON.stringify({
          success: false,
          error: { code: 'FORBIDDEN', message: 'Forbidden' },
        }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ success: true, data: INITIAL_STATE }),
    });
  });

  await page.addScriptTag({ content: script });
  await page.evaluate(() => {
    (window as unknown as { mountOnboarding: () => void }).mountOnboarding();
  });

  await expect(
    page.getByText('Bạn không có quyền truy cập quy trình thiết lập của cửa hàng.')
  ).toBeVisible();
  await page.getByRole('button', { name: /Thử lại/i }).click();
  await expect(page.getByText('Hồ sơ shop', { exact: true })).toBeVisible();
});
