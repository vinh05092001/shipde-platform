import AxeBuilder from '@axe-core/playwright';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page, type Route } from '@playwright/test';

// FEAT-CAR-04 Slice B (AC-CAR-04-09): the real ConnectionTestAction rows, wired the way the
// SCR-CAR-01 accounts tab wires them, against stubbed testCarrierAccount answers. Fails on page
// errors, console errors, foreign or failed requests and any HTTP error the test did not declare.
const ORIGIN = 'http://connection-test.test';
const id = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const ACCOUNTS = [
  { id: id(1), carrier_code: 'GHN', alias: 'GHN Kho Quận 1', status: 'TESTING' },
  { id: id(2), carrier_code: 'GHN', alias: 'GHN Kho Thủ Đức', status: 'ACTIVE' },
  { id: id(3), carrier_code: 'GHTK', alias: 'GHTK Kho chính', status: 'ACTIVE' },
  { id: id(4), carrier_code: 'GHN', alias: 'GHN Kho cũ', status: 'INVALID' },
];
const result = (extra: object = {}) => ({
  account_status: 'ACTIVE',
  checked_at: '2026-12-03T02:15:00.000Z',
  latency_ms: 312,
  error_code: null,
  capabilities: ['AUTHENTICATE', 'SHOP_ACCESS'],
  ...extra,
});
const accepted = (n: number, status = 'SUCCEEDED', res: object | null = result()) => ({
  status: 202,
  json: {
    data: {
      command_id: '11111111-2222-4333-8444-555555555555',
      resource_id: id(n),
      status,
      result: res,
    },
    meta: { correlation_id: `corr-202-${n}` },
  },
});
const failure = (status: number, code = 'X', headers: Record<string, string> = {}) => ({
  status,
  headers,
  json: {
    error: { code, message: 'backend diagnostic secret', retryable: status >= 500 },
    meta: { correlation_id: `corr-${status}` },
  },
});

let script: string;
test.beforeAll(async () => {
  const require = createRequire(resolve('package.json'));
  const { build } = require(createRequire(require.resolve('tsx')).resolve('esbuild'));
  const bundle = await build({
    stdin: {
      contents: `import React, { useState } from 'react';
        import { createRoot } from 'react-dom/client';
        import { ConnectionTestAction } from './src/features/carriers/connection-test';
        const accounts = ${JSON.stringify(ACCOUNTS)};
        function Harness() {
          const [lockedFor, setLockedFor] = useState(null);
          const [refreshes, setRefreshes] = useState(0);
          return <div>
            {accounts.map((a) => <section key={a.id} aria-label={a.alias}>
              <h2>{a.carrier_code} - {a.alias}</h2>
              <ConnectionTestAction account={a} token="tok-1"
                locked={lockedFor !== null && lockedFor.token === 'tok-1'}
                onForbidden={(owner) => setLockedFor({ token: owner })}
                onSignIn={() => sessionStorage.setItem('signedOut', '1')}
                onSettled={() => setRefreshes((n) => n + 1)} />
            </section>)}
            <p data-testid="refreshes">{refreshes}</p>
          </div>;
        }
        createRoot(document.getElementById('root')).render(<Harness />);`,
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
    tsconfig: resolve('tsconfig.json'),
  });
  script = bundle.outputFiles[0].text;
});

type Reply = Parameters<Route['fulfill']>[0];
type Sent = { account: string; key: string };
const state = new WeakMap<Page, { problems: string[]; allowed: number[]; sent: Sent[] }>();
let replies: (Reply | Promise<Reply>)[];

async function open(page: Page, ...first: (Reply | Promise<Reply>)[]) {
  replies = first;
  await page.goto(`${ORIGIN}/`);
  await page.addScriptTag({ content: script });
}

test.beforeEach(async ({ page }) => {
  const s = { problems: [] as string[], allowed: [] as number[], sent: [] as Sent[] };
  state.set(page, s);
  page.on('pageerror', (error) => s.problems.push(`pageerror: ${error.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
      s.problems.push(`console: ${m.text()}`);
  });
  page.on('request', (r) => {
    if (new URL(r.url()).origin !== ORIGIN) s.problems.push(`foreign: ${r.url()}`);
  });
  page.on('requestfailed', (r) => s.problems.push(`failed: ${r.url()}`));
  page.on('response', (r) => {
    if (r.status() >= 400 && !s.allowed.includes(r.status()))
      s.problems.push(`HTTP ${r.status()}: ${r.url()}`);
  });
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<main id="root"></main>' })
  );
  await page.route(`${ORIGIN}/api/v1/carrier-accounts/*/test`, async (route) => {
    const request = route.request();
    expect(request.method()).toBe('POST');
    expect(request.headers().authorization).toBe('Bearer tok-1');
    expect(request.postData()).toBeNull();
    const key = request.headers()['idempotency-key'];
    expect(key).toMatch(/^[\x21-\x7e]{16,128}$/);
    s.sent.push({ account: new URL(request.url()).pathname.split('/')[4], key });
    return route.fulfill(await (replies.shift() ?? failure(500)));
  });
});

test.afterEach(async ({ page }) => {
  expect(state.get(page)?.problems).toEqual([]);
});

const allow = (page: Page, ...statuses: number[]) => state.get(page)?.allowed.push(...statuses);
const sent = (page: Page) => state.get(page)?.sent ?? [];
const row = (page: Page, alias: string) => page.getByRole('region', { name: alias });
const action = (page: Page, alias: string) => row(page, alias).getByRole('button');
const deferred = () => {
  let release!: (r: Reply) => void;
  const promise = new Promise<Reply>((r) => (release = r));
  return { promise, release };
};

test('a passing test shows pending, the exercised access and a cooldown', async ({ page }) => {
  const reply = deferred();
  await open(page, reply.promise);
  const first = row(page, 'GHN Kho Quận 1');
  await action(page, 'GHN Kho Quận 1').click();
  await expect(first.getByRole('status')).toContainText('Đang gọi hãng');
  await expect(action(page, 'GHN Kho Quận 1')).toHaveAttribute('aria-disabled', 'true');
  // Enter and clicks while pending send nothing more.
  await action(page, 'GHN Kho Quận 1').press('Enter');
  await action(page, 'GHN Kho Quận 1').click({ force: true });
  reply.release(accepted(1));
  const outcome = first.getByRole('status');
  await expect(outcome).toContainText('Kết nối thành công.');
  await expect(outcome).toContainText('Xác thực, Truy cập cửa hàng đã khai báo');
  await expect(outcome).toContainText('Trạng thái tài khoản sau kiểm tra: Đang hoạt động');
  await expect(outcome).toContainText('03/12/2026');
  await expect(outcome).toContainText('09:15');
  await expect(outcome).toContainText('Độ trễ 312 ms');
  await expect(outcome).toContainText('corr-202-1');
  await expect(page.getByTestId('refreshes')).toHaveText('1');
  await expect(action(page, 'GHN Kho Quận 1')).toHaveText(/Kiểm tra lại sau (30|29) giây/);
  await action(page, 'GHN Kho Quận 1').click({ force: true });
  expect(sent(page)).toHaveLength(1);
  const axe = new AxeBuilder({ page }).include('#root');
  expect((await axe.analyze()).violations).toEqual([]);
});

test('a rejected credential reads as invalid; a timeout keeps the account', async ({ page }) => {
  await open(
    page,
    accepted(
      1,
      'FAILED',
      result({ account_status: 'INVALID', error_code: 'CARRIER_AUTH_REQUIRED', capabilities: [] })
    ),
    accepted(
      2,
      'FAILED',
      result({ error_code: 'CARRIER_TIMEOUT', capabilities: [], latency_ms: 5000 })
    )
  );
  await action(page, 'GHN Kho Quận 1').click();
  const invalid = row(page, 'GHN Kho Quận 1').getByRole('status');
  await expect(invalid).toContainText('Kiểm tra kết nối không thành công.');
  await expect(invalid).toContainText('Hãng từ chối thông tin xác thực đã lưu');
  await expect(invalid).toContainText('chưa có năng lực nào');
  await expect(invalid).toContainText('Trạng thái tài khoản sau kiểm tra: Không hợp lệ');
  await action(page, 'GHN Kho Thủ Đức').click();
  const transient = row(page, 'GHN Kho Thủ Đức').getByRole('status');
  await expect(transient).toContainText('Hãng không phản hồi kịp thời');
  await expect(transient).toContainText('Trạng thái tài khoản sau kiểm tra: Đang hoạt động');
  await expect(page.getByTestId('refreshes')).toHaveText('2');
  expect(new Set(sent(page).map((s) => s.key)).size).toBe(2);
});

test('a lost answer retries with the same key; a key conflict starts afresh', async ({ page }) => {
  allow(page, 503, 409);
  await open(
    page,
    failure(503, 'SERVICE_UNAVAILABLE'),
    accepted(1),
    failure(409, 'IDEMPOTENCY_CONFLICT'),
    { status: 202, json: { ...accepted(2).json, extra: 'credential-suffix' } },
    accepted(2)
  );
  await action(page, 'GHN Kho Quận 1').click();
  const lost = row(page, 'GHN Kho Quận 1').getByRole('alert');
  await expect(lost).toContainText('có thể đã được ghi nhận');
  await expect(lost).toContainText('corr-503');
  await action(page, 'GHN Kho Quận 1').click();
  await expect(row(page, 'GHN Kho Quận 1').getByRole('status')).toContainText(
    'Kết nối thành công.'
  );
  await action(page, 'GHN Kho Thủ Đức').click();
  await expect(row(page, 'GHN Kho Thủ Đức').getByRole('alert')).toContainText('Mã yêu cầu đã dùng');
  await action(page, 'GHN Kho Thủ Đức').click();
  await expect(row(page, 'GHN Kho Thủ Đức').getByRole('alert')).toContainText(
    'Chưa nhận được kết quả'
  );
  await action(page, 'GHN Kho Thủ Đức').click();
  await expect(row(page, 'GHN Kho Thủ Đức').getByRole('status')).toContainText(
    'Kết nối thành công.'
  );
  const [a, b, c, d, e] = sent(page);
  expect(b.key).toBe(a.key);
  expect(c.key).not.toBe(a.key);
  expect(d.key).not.toBe(c.key);
  expect(e.key).toBe(d.key);
  await expect(page.getByText('backend diagnostic')).toHaveCount(0);
  await expect(page.getByText('credential-suffix')).toHaveCount(0);
});

test('429 shows the cooldown from Retry-After and unlocks when it ends', async ({ page }) => {
  allow(page, 429);
  await open(page, failure(429, 'CARRIER_TEST_RATE_LIMITED', { 'Retry-After': '2' }), accepted(1));
  await action(page, 'GHN Kho Quận 1').click();
  const limited = row(page, 'GHN Kho Quận 1').getByRole('alert');
  await expect(limited).toContainText('Tài khoản vừa được kiểm tra');
  await expect(action(page, 'GHN Kho Quận 1')).toHaveText(/Kiểm tra lại sau [12] giây/);
  await expect(action(page, 'GHN Kho Quận 1')).toHaveText('Thử lại', { timeout: 5000 });
  await action(page, 'GHN Kho Quận 1').click();
  await expect(row(page, 'GHN Kho Quận 1').getByRole('status')).toContainText(
    'Kết nối thành công.'
  );
  const [first, second] = sent(page);
  expect(second.key).toBe(first.key);
});

test('403 locks every row; other carriers and invalid accounts explain why', async ({ page }) => {
  allow(page, 403);
  await open(page, failure(403));
  await expect(row(page, 'GHTK Kho chính')).toContainText('chỉ hỗ trợ tài khoản GHN');
  await expect(row(page, 'GHN Kho cũ')).toContainText('cần cập nhật thông tin xác thực');
  await expect(page.getByRole('button')).toHaveCount(2);
  await action(page, 'GHN Kho Thủ Đức').click();
  await expect(row(page, 'GHN Kho Thủ Đức').getByRole('alert')).toContainText('corr-403');
  await expect(page.getByRole('button')).toHaveCount(0);
  const lockedNote = 'Bạn không có quyền kiểm tra kết nối tài khoản hãng.';
  await expect(page.getByText(lockedNote, { exact: true })).toHaveCount(4);
  expect(sent(page)).toHaveLength(1);
});

test('401 asks to sign in again and clears the session first', async ({ page }) => {
  allow(page, 401);
  await open(page, failure(401, 'SESSION_INVALID'));
  await action(page, 'GHN Kho Quận 1').click();
  const expired = row(page, 'GHN Kho Quận 1').getByRole('alert');
  await expect(expired).toContainText('Phiên đăng nhập đã hết hạn');
  await expired.getByRole('link', { name: 'Đăng nhập lại' }).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('signedOut'))).toBe('1');
});

test('404 and a state conflict refresh the list; 503 not configured records nothing', async ({
  page,
}) => {
  allow(page, 404, 409, 503);
  await open(
    page,
    failure(404, 'NOT_FOUND'),
    failure(409, 'CARRIER_ACCOUNT_STATE_CONFLICT'),
    failure(503, 'CARRIER_VERIFICATION_UNAVAILABLE')
  );
  await action(page, 'GHN Kho Quận 1').click();
  await expect(row(page, 'GHN Kho Quận 1').getByRole('alert')).toContainText('Không tìm thấy');
  await action(page, 'GHN Kho Thủ Đức').click();
  await expect(row(page, 'GHN Kho Thủ Đức').getByRole('alert')).toContainText(
    'không còn ở trạng thái'
  );
  await expect(page.getByTestId('refreshes')).toHaveText('2');
  await action(page, 'GHN Kho Quận 1').click();
  await expect(row(page, 'GHN Kho Quận 1').getByRole('alert')).toContainText('chưa được cấu hình');
  await expect(page.getByTestId('refreshes')).toHaveText('2');
  const [a, , c] = sent(page);
  expect(c.key).not.toBe(a.key);
});
