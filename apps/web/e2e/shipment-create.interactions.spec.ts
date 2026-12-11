import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { contractErrors } from './openapi-response';
import { ACCOUNT, accounts, command, isAccountOptions } from './shipment-create-fixtures';
import { ID, ORIGIN, draft, failure, versions, type Stub } from './shipment-draft-fixtures';

// FEAT-SHP-02 Slice B (AC-SHP-02-10): the real DraftSection with the CreateSection action against
// stubbed draft, account and create answers, each checked against its OpenAPI response schema
// before it is served. The screen sends one key per draft, resends exactly that key and body after
// an unknown outcome, and never offers a create for a draft that is not DRAFT.
type Queued = Stub | 'timeout';
let script = '';
let gets: Stub[] = [];
let creates: Queued[] = [];
let settles: Queued[] = [];
const settled = new WeakMap<Page, unknown[]>();
const sent = new WeakMap<Page, { key: string; body: unknown }[]>();
const problems = new WeakMap<Page, string[]>();

test.beforeAll(async () => {
  const { build } = createRequire(resolve('package.json'))('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { DraftSection } from './src/features/shipment-drafts/DraftSection';
        import { CreateSection } from './src/features/shipment-create/CreateSection';
        import { comparisonChoice } from './src/features/shipment-create/comparison-choice';
        const choice = comparisonChoice(Object.fromEntries(new URLSearchParams(location.search)));
        const expired = () => sessionStorage.setItem('expired', '1');
        createRoot(document.getElementById('root')).render(
          <DraftSection id="${ID}" token="tok-1" onExpired={expired}
            action={(c) => <CreateSection token="tok-1" onExpired={expired} choice={choice} {...c} />} />);`,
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

test.beforeEach(async ({ page }) => {
  const seen: string[] = [];
  problems.set(page, seen);
  sent.set(page, []);
  settled.set(page, []);
  page.on('pageerror', (e) => seen.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource'))
      seen.push(`console: ${m.text()}`);
  });
  const serve = (route: Parameters<Parameters<Page['route']>[1]>[0], op: string, stub: Stub) => {
    expect(contractErrors(op, stub.status, stub.json), op).toEqual([]);
    return route.fulfill(stub);
  };
  await page.route(`${ORIGIN}/**`, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<main id="root"></main>' })
  );
  // listCarrierAccounts uses OpenAPI 3.0 `nullable`, which the stub checker does not handle; the
  // screen reads it through the FEAT-CAR-02 closed decoder (`listAccounts`) instead.
  await page.route(
    (url) => url.origin === ORIGIN && isAccountOptions(url),
    (route) => route.fulfill(accounts())
  );
  await page.route(`${ORIGIN}/api/v1/shipment-drafts/**`, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path.endsWith('/versions')) return serve(route, 'listShipmentDraftVersions', versions(3));
    if (request.method() === 'GET')
      return serve(route, 'getShipmentDraft', gets.shift() ?? draft(3));
    if (path.endsWith('/create/reconcile')) {
      // Slice C (D21): the settle body, sent without an Idempotency-Key.
      expect(request.headers()['idempotency-key']).toBeUndefined();
      settled.get(page)?.push(request.postDataJSON());
      const next = settles.shift();
      if (!next || next === 'timeout') return route.abort('timedout');
      return serve(route, 'settleShipmentCreate', next);
    }
    expect(path).toBe(`/api/v1/shipment-drafts/${ID}/create`);
    const key = request.headers()['idempotency-key'];
    sent.get(page)?.push({ key, body: request.postDataJSON() });
    const next = creates.shift();
    if (!next || next === 'timeout') return route.abort('timedout');
    return serve(route, 'createShipmentFromDraft', next);
  });
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)).toEqual([]);
});

async function open(
  page: Page,
  queues: { get?: Stub[]; create?: Queued[]; settle?: Queued[] },
  query = ''
) {
  gets = queues.get ?? [];
  creates = queues.create ?? [];
  settles = queues.settle ?? [];
  await page.goto(`${ORIGIN}/${query}`);
  await page.addScriptTag({ content: script });
  await expect(page.getByTestId('draft-version')).toHaveText(/Phiên bản \d/);
}
const sendButton = (page: Page) => page.getByTestId('create-send');

test('preselects the exact comparison option and blocks booking without price evidence', async ({
  page,
}) => {
  await open(page, {}, `?carrier_account_id=${ACCOUNT}&service_code=GHN_23&handoff=dropoff`);
  await expect(page.getByLabel('Tài khoản hãng vận chuyển')).toHaveValue(ACCOUNT);
  await expect(page.getByText('Đã chọn: GHN GHN_23 · Chưa có dữ liệu')).toBeVisible();
  await expect(page.getByText('Tự mang ra bưu cục')).toBeVisible();
  await expect(sendButton(page)).toBeDisabled();
  expect(sent.get(page)).toHaveLength(0);
});

test('one press books the version on screen with an ACTION account and shows the waybill', async ({
  page,
}) => {
  await open(page, {
    get: [draft(3), draft(3, { status: 'CREATED' })],
    create: [command('CREATED', 3)],
  });
  const select = page.getByLabel('Tài khoản hãng vận chuyển');
  // The OBSERVE account is not offered (D16).
  await expect(select.locator('option')).toHaveCount(2);
  await expect(sendButton(page)).toBeDisabled();
  await select.selectOption(ACCOUNT);
  await expect(sendButton(page)).toBeEnabled();
  await sendButton(page).click();
  await expect(page.getByTestId('create-created')).toContainText('GHN123ABC');
  await expect(sendButton(page)).toHaveCount(0);
  const calls = sent.get(page) ?? [];
  expect(calls).toEqual([
    { key: calls[0]?.key, body: { version: 3, carrier_account_id: ACCOUNT } },
  ]);
  expect(calls[0]?.key).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
});

test('an unknown outcome survives a reload and is only ever resent with the same key and body', async ({
  page,
}) => {
  await open(page, {
    // The first read, the read after the reload (the claim moved the draft), the read after the
    // unknown answer and the read after the created answer.
    get: [
      draft(3),
      draft(3, { status: 'CREATING' }),
      draft(3, { status: 'CREATE_OUTCOME_UNKNOWN' }),
      draft(3, { status: 'CREATED' }),
    ],
    create: ['timeout', command('CREATE_OUTCOME_UNKNOWN', 3), command('CREATED', 3)],
  });
  await page.getByLabel('Tài khoản hãng vận chuyển').selectOption(ACCOUNT);
  await sendButton(page).click();
  // The lost answer: the key stays and only a check is offered.
  await expect(page.getByTestId('create-error')).toContainText('Chưa rõ vận đơn');
  await expect(page.getByTestId('create-check')).toBeVisible();
  await expect(sendButton(page)).toHaveCount(0);
  expect(sent.get(page)).toHaveLength(1);
  await page.reload();
  await page.addScriptTag({ content: script });
  // The reopened tab asks once with the frozen key; wait for that recorded answer.
  await expect(page.getByTestId('create-check')).toContainText('Mã tham chiếu');
  await expect(page.getByTestId('create-check-again')).toBeEnabled();
  await expect(sendButton(page)).toHaveCount(0);
  expect(sent.get(page)).toHaveLength(2);
  await page.getByTestId('create-check-again').click();
  await expect(page.getByTestId('create-created')).toContainText('GHN123ABC');
  const calls = sent.get(page) ?? [];
  expect(calls).toHaveLength(3);
  for (const call of calls) expect(call).toEqual(calls[0]);
});

test('a rejected create shows the failure and the next action, with no resend', async ({
  page,
}) => {
  await open(page, {
    get: [draft(3), draft(3, { status: 'CREATE_FAILED' })],
    create: [command('CREATE_FAILED', 3)],
  });
  await page.getByLabel('Tài khoản hãng vận chuyển').selectOption(ACCOUNT);
  await expect(sendButton(page)).toBeEnabled();
  await sendButton(page).click();
  await expect(page.getByTestId('create-failed')).toContainText('tạo bản nháp mới');
  await expect(page.getByTestId('create-check')).toHaveCount(0);
  await expect(sendButton(page)).toHaveCount(0);
  expect(sent.get(page)).toHaveLength(1);
});

test('a draft sent elsewhere with an unknown outcome is blocked, never offered a create', async ({
  page,
}) => {
  await open(page, { get: [draft(3, { status: 'CREATE_OUTCOME_UNKNOWN' })] });
  await expect(page.getByTestId('create-blocked')).toBeVisible();
  await expect(sendButton(page)).toHaveCount(0);
  expect(sent.get(page)).toEqual([]);
});

test('an unsaved edit keeps the create disabled until it is saved', async ({ page }) => {
  await open(page, {});
  await page.getByLabel('Tài khoản hãng vận chuyển').selectOption(ACCOUNT);
  await expect(sendButton(page)).toBeEnabled();
  await page.getByLabel('Tiền thu hộ COD (VND)').fill('1');
  await expect(sendButton(page)).toBeDisabled();
  expect(sent.get(page)).toEqual([]);
});

// Slice C (AC-SHP-02-11): the command this tab sent waits for a person.
const manual = () => command('CREATE_OUTCOME_UNKNOWN', 3, { next_action: 'MANUAL_RECONCILIATION' });
async function sendToManual(page: Page) {
  await page.getByLabel('Tài khoản hãng vận chuyển').selectOption(ACCOUNT);
  await sendButton(page).click();
  await expect(page.getByTestId('settle-form')).toBeVisible();
}

test('a person records the waybill only after confirming with the carrier', async ({ page }) => {
  await open(page, {
    get: [
      draft(3),
      draft(3, { status: 'CREATE_OUTCOME_UNKNOWN' }),
      draft(3, { status: 'CREATED' }),
    ],
    create: [manual()],
    settle: [command('CREATED', 3)],
  });
  await sendToManual(page);
  const settle = page.getByTestId('settle-send');
  await page.getByLabel('Hãng đã tạo vận đơn').check();
  await page.getByLabel('Mã vận đơn hãng đã cấp').fill('GHN 123');
  await expect(settle).toBeDisabled();
  await page.getByTestId('settle-confirm').check();
  await settle.click();
  // An invalid waybill is refused on screen; nothing is sent.
  await expect(page.getByLabel('Mã vận đơn hãng đã cấp')).toHaveAttribute('aria-invalid', 'true');
  expect(settled.get(page)).toEqual([]);
  await page.getByLabel('Mã vận đơn hãng đã cấp').fill(' GHN123ABC ');
  await settle.click();
  await expect(page.getByTestId('create-created')).toContainText('GHN123ABC');
  expect(settled.get(page)).toEqual([
    { attempt: 1, outcome: 'CREATED', waybill_code: 'GHN123ABC' },
  ]);
  expect(sent.get(page)).toHaveLength(1);
});

test('an unanswered settle locks the chosen outcome and resends exactly it', async ({ page }) => {
  await open(page, {
    get: [
      draft(3),
      draft(3, { status: 'CREATE_OUTCOME_UNKNOWN' }),
      draft(3, { status: 'CREATE_FAILED' }),
    ],
    create: [manual()],
    settle: ['timeout', command('CREATE_FAILED', 3, { failure_code: 'CONFIRMED_NOT_CREATED' })],
  });
  await sendToManual(page);
  await page.getByLabel('Hãng xác nhận chưa tạo vận đơn').check();
  await page.getByTestId('settle-confirm').check();
  await page.getByTestId('settle-send').click();
  await expect(page.getByTestId('settle-error')).toContainText('có thể đã được ghi');
  await expect(page.getByLabel('Hãng đã tạo vận đơn')).toBeDisabled();
  await page.getByTestId('settle-send').click();
  await expect(page.getByTestId('create-failed')).toContainText('tạo bản nháp mới');
  const body = { attempt: 1, outcome: 'NOT_CREATED', waybill_code: null };
  expect(settled.get(page)).toEqual([body, body]);
});

test('a settle someone else made first re-reads the command with the frozen key', async ({
  page,
}) => {
  await open(page, {
    get: [
      draft(3),
      draft(3, { status: 'CREATE_OUTCOME_UNKNOWN' }),
      draft(3, { status: 'CREATED' }),
    ],
    create: [manual(), command('CREATED', 3)],
    settle: [failure(409, 'RECONCILIATION_NOT_REQUIRED')],
  });
  await sendToManual(page);
  await page.getByLabel('Hãng xác nhận chưa tạo vận đơn').check();
  await page.getByTestId('settle-confirm').check();
  await page.getByTestId('settle-send').click();
  await expect(page.getByTestId('create-created')).toContainText('GHN123ABC');
  const calls = sent.get(page) ?? [];
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(calls[0]);
});
