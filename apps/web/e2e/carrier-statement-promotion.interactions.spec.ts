import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import {
  ACCOUNT,
  blockedIssuesPage1,
  blockedReport,
  ok,
  stagedIssuesPage,
  stagedReport,
} from '../src/tests/carrier-statement-validation-fixture';
import { contractErrors } from './openapi-response';

// FEAT-IMP-04 Slice B3 (AC-IMP-04-26…29, D39–D44): real CarrierStatementsPage + AuthProvider
// bundled with bun build against stubbed upload, history, validation, audit-period, and A3
// promotion endpoints. Every on-contract stub is checked against docs/product-spec/contracts/openapi.yaml.
const ORIGIN = 'http://carrier-statement-promotion.test';
const UPLOAD_PATH = '/api/v1/carrier-statements/imports';
const PERIODS_PATH = '/api/v1/audit-periods';

const IMPORT_1 = '22222222-2222-4222-8222-222222222222';
const IMPORT_2 = '33333333-3333-4333-8333-333333333333';
const OLD_IMPORT = '77777777-7777-4777-8777-777777777777';
const PERIOD_OPEN_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const PERIOD_OPEN_2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const PERIOD_CLOSED_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa9';
const BATCH_1 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const BATCH_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
const ACTOR_ID = '44444444-4444-4444-8444-444444444444';
const RAW_FILE_ID = '55555555-5555-4555-8555-555555555555';
const TOKEN = `e30.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64')}.x`;
const SERVER_TEXT = 'SERVER-PROMOTION-SECRET-DIAGNOSTIC';

const GET_IMPORT_RE = /^\/api\/v1\/carrier-statements\/imports\/([^/]+)$/;
const VALIDATION_RE = /^\/api\/v1\/carrier-statements\/imports\/([^/]+)\/validation$/;
const VALIDATION_ISSUES_RE =
  /^\/api\/v1\/carrier-statements\/imports\/([^/]+)\/validation\/issues$/;
const PROMOTION_RE = /^\/api\/v1\/carrier-statements\/imports\/([^/]+)\/promotion$/;

interface StubReply {
  status: number;
  json?: unknown;
  body?: string;
  contentType?: string;
  headers?: Record<string, string>;
  offContract?: boolean;
}

type Answer = StubReply | 'drop' | ((route: Route) => Promise<void> | void);

interface SeenPeriodRead {
  search: string;
  params: Record<string, string>;
  auth: string | undefined;
}

interface SeenPromotion {
  importId: string;
  auth: string | undefined;
  body: Record<string, unknown>;
}

interface Harness {
  optionsFailure?: StubReply;
  uploads: Answer[];
  listImports: Answer[];
  getImports: Answer[];
  validations: Answer[];
  issuePages: Answer[];
  periods: Answer[];
  promotions: Answer[];
  seenPeriods: SeenPeriodRead[];
  seenPromotions: SeenPromotion[];
  allowedStatuses: number[];
  allowedFailures: string[];
  problems: string[];
}

function makeImportPayload(
  status: 'STAGED' | 'BLOCKED',
  over: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    id: IMPORT_1,
    carrier_account_id: ACCOUNT,
    revision: 2,
    status,
    file_name: 'bang-ke.csv',
    file_size_bytes: 128,
    file_sha256: 'a'.repeat(64),
    mapping_version: 1,
    normalization_version: 1,
    line_count: status === 'BLOCKED' ? 9 : 5,
    error_line_count: status === 'BLOCKED' ? 1 : 0,
    warning_line_count: status === 'BLOCKED' ? 6 : 1,
    batches: [
      {
        batch_ref: 'LOT-01',
        line_count: 3,
        cod_total_vnd: 1_500_000,
        fee_total_vnd: 45_000,
        declared_cod_total_vnd: status === 'BLOCKED' ? 1_400_000 : 1_500_000,
        declared_fee_total_vnd: 45_000,
        control_status: status === 'BLOCKED' ? 'MISMATCH' : 'MATCHED',
      },
      {
        batch_ref: 'LOT-02',
        line_count: 2,
        cod_total_vnd: 600_000,
        fee_total_vnd: 30_000,
        declared_cod_total_vnd: 600_000,
        declared_fee_total_vnd: 30_000,
        control_status: 'MATCHED',
      },
    ],
    issues:
      status === 'BLOCKED'
        ? [{ row_number: 4, field: 'cod_vnd', code: 'INVALID_AMOUNT', severity: 'BLOCKING' }]
        : [
            {
              row_number: 3,
              field: 'charged_weight_g',
              code: 'DATA_INCOMPLETE',
              severity: 'WARNING',
            },
          ],
    issues_truncated: false,
    created_by: ACTOR_ID,
    created_at: '2026-12-06T03:00:00.000Z',
    ...over,
  };
}

function makeSummaryPayload(
  status: 'STAGED' | 'BLOCKED',
  over: Record<string, unknown> = {}
): Record<string, unknown> {
  const full = makeImportPayload(status, over);
  const { issues: _i, issues_truncated: _t, ...summary } = full;
  return summary;
}

function makePeriod(
  id: string,
  status: 'OPEN' | 'CLOSED',
  start: string,
  end: string,
  account = ACCOUNT
): Record<string, unknown> {
  return {
    id,
    carrier_account_id: account,
    period_start: start,
    period_end: end,
    status,
    closed_at: status === 'CLOSED' ? '2026-12-01T02:00:00.000Z' : null,
    closed_by: status === 'CLOSED' ? ACTOR_ID : null,
    created_by: ACTOR_ID,
    created_at: '2026-12-01T00:00:00.000Z',
  };
}

function makePromotionData(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    import_id: IMPORT_1,
    revision: 2,
    period_id: PERIOD_OPEN_1,
    raw_source_file_id: RAW_FILE_ID,
    promoted_by: ACTOR_ID,
    promoted_at: '2026-12-06T04:15:00.000Z',
    batches: [
      {
        settlement_batch_id: BATCH_1,
        external_batch_ref: 'LOT-01',
        line_count: 3,
        carrier_reported_amount_vnd: 1_455_000,
        outcome: 'CREATED',
        superseded_import_id: null,
      },
      {
        settlement_batch_id: BATCH_2,
        external_batch_ref: 'LOT-02',
        line_count: 2,
        carrier_reported_amount_vnd: 570_000,
        outcome: 'SUPERSEDED',
        superseded_import_id: OLD_IMPORT,
      },
    ],
    ...over,
  };
}

const periodsReply = (
  items: Record<string, unknown>[],
  correlationId = 'corr-periods-1',
  page = 1
): StubReply => ({
  status: 200,
  json: {
    data: items,
    meta: { correlation_id: correlationId, page, page_size: 200 },
  },
});

const promotionReply = (
  status: 200 | 201,
  over: Record<string, unknown> = {},
  correlationId = `corr-promo-${status}`,
  offContract = false
): StubReply => ({
  status,
  offContract,
  json: {
    data: makePromotionData(over),
    meta: { correlation_id: correlationId },
  },
});

const errorReply = (
  status: number,
  code: string,
  correlationId: string,
  extra: Record<string, unknown> = {}
): StubReply => ({
  status,
  json: {
    error: {
      code,
      message: SERVER_TEXT,
      retryable: status === 503 || code === 'CONFLICT',
      ...extra,
    },
    meta: { correlation_id: correlationId },
  },
});

let bundleScript: string | null = null;
let tokenCss: string | null = null;

async function ensureBundle(): Promise<{ bundleScript: string; tokenCss: string }> {
  if (bundleScript !== null && tokenCss !== null) {
    return { bundleScript, tokenCss };
  }
  const webRoot = resolve(process.cwd());
  const require = createRequire(resolve(webRoot, 'package.json'));
  const tailwind = require('@tailwindcss/postcss');
  const postcss = require(
    createRequire(require.resolve('@tailwindcss/postcss')).resolve('postcss')
  );
  const globalsPath = resolve(webRoot, 'src/app/globals.css');
  const globalsSource = readFileSync(globalsPath, 'utf8').replace(
    /^@import url\([^)]*\);\r?\n/m,
    ''
  );
  const compiled = await postcss([tailwind({ base: webRoot })]).process(globalsSource, {
    from: globalsPath,
  });
  const css = compiled.css as string;
  const cacheDir = resolve(webRoot, 'node_modules', '.cache');
  mkdirSync(cacheDir, { recursive: true });
  const entry = resolve(
    cacheDir,
    `carrier-statement-promotion-entry-${process.pid}-${Date.now()}.tsx`
  );
  writeFileSync(
    entry,
    `import React from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider } from '../../src/context/AuthContext';
import CarrierStatementsPage from '../../src/app/reconciliation/carrier-statements/page';
window.history.replaceState(null, '', '/reconciliation/carrier-statements');
createRoot(document.getElementById('root')!).render(
  <React.StrictMode><AuthProvider><CarrierStatementsPage /></AuthProvider></React.StrictMode>
);
`,
    'utf8'
  );
  try {
    bundleScript = execFileSync(
      'bun',
      [
        'build',
        entry,
        '--target=browser',
        '--format=iife',
        '--define',
        'process.env={}',
        '--define',
        'process.env.NODE_ENV="development"',
        '--define',
        `process.env.NEXT_PUBLIC_API_URL=${JSON.stringify(ORIGIN)}`,
      ],
      { cwd: webRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
    );
  } finally {
    rmSync(entry, { force: true });
  }
  tokenCss = css;
  return { bundleScript: bundleScript!, tokenCss: tokenCss! };
}

async function fulfillAnswer(
  route: Route,
  queue: Answer[],
  operation: string,
  problems: string[]
): Promise<void> {
  const next = queue.length > 1 ? queue.shift()! : queue[0];
  if (!next) {
    problems.push(`unanswered ${operation}: ${route.request().url()}`);
    await route.fulfill({ status: 500, contentType: 'application/json', body: '{}' });
    return;
  }
  if (next === 'drop') {
    await route.abort('connectionreset');
    return;
  }
  if (typeof next === 'function') {
    await next(route);
    return;
  }
  if (!next.offContract && next.json !== undefined) {
    expect(contractErrors(operation, next.status, next.json), operation).toEqual([]);
  }
  await route.fulfill({
    status: next.status,
    contentType: next.contentType ?? (next.json !== undefined ? 'application/json' : 'text/plain'),
    headers: next.headers,
    body: next.json !== undefined ? JSON.stringify(next.json) : (next.body ?? ''),
  });
}

async function openPage(page: Page, h: Harness): Promise<void> {
  const { bundleScript: script, tokenCss: css } = await ensureBundle();

  page.on('pageerror', (err) => h.problems.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.text().startsWith('Failed to load resource')) {
      h.problems.push(`console.error: ${msg.text()}`);
    }
  });
  page.on('request', (req) => {
    if (new URL(req.url()).origin !== ORIGIN) {
      h.problems.push(`foreign request: ${req.method()} ${req.url()}`);
    }
  });
  page.on('requestfailed', (req) => {
    const reason = req.failure()?.errorText ?? 'unknown';
    if (!h.allowedFailures.includes(reason)) {
      h.problems.push(`requestfailed (${reason}): ${req.method()} ${req.url()}`);
    }
  });
  page.on('response', (res) => {
    if (res.status() >= 400 && !h.allowedStatuses.includes(res.status())) {
      h.problems.push(`unexpected HTTP ${res.status()}: ${res.url()}`);
    }
  });

  await page.route('**/*', async (route) => {
    const req = route.request();
    h.problems.push(`unexpected route: ${req.method()} ${req.url()}`);
    await route.abort('blockedbyclient');
  });

  await page.route(
    (url) => url.origin === ORIGIN && !url.pathname.startsWith('/api/'),
    (route) =>
      route.fulfill({
        contentType: 'text/html; charset=utf-8',
        body: `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>Bảng kê hãng</title><style>${css}</style></head><body><div id="root"></div></body></html>`,
      })
  );

  await page.route(`${ORIGIN}/api/v1/**`, async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const method = req.method();
    if (url.pathname === UPLOAD_PATH && method === 'POST') {
      await fulfillAnswer(route, h.uploads, 'importCarrierStatement', h.problems);
      return;
    }
    if (url.pathname === UPLOAD_PATH && method === 'GET') {
      await fulfillAnswer(route, h.listImports, 'listCarrierStatementImports', h.problems);
      return;
    }
    const getMatch = GET_IMPORT_RE.exec(url.pathname);
    if (getMatch && method === 'GET') {
      await fulfillAnswer(route, h.getImports, 'getCarrierStatementImport', h.problems);
      return;
    }
    if (VALIDATION_RE.test(url.pathname) && method === 'GET') {
      await fulfillAnswer(route, h.validations, 'getCarrierStatementValidation', h.problems);
      return;
    }
    if (VALIDATION_ISSUES_RE.test(url.pathname) && method === 'GET') {
      await fulfillAnswer(route, h.issuePages, 'listCarrierStatementValidationIssues', h.problems);
      return;
    }
    if (url.pathname === PERIODS_PATH && method === 'GET') {
      h.seenPeriods.push({
        search: url.search,
        params: Object.fromEntries(url.searchParams.entries()),
        auth: req.headers().authorization,
      });
      await fulfillAnswer(route, h.periods, 'listAuditPeriods', h.problems);
      return;
    }
    const promoMatch = PROMOTION_RE.exec(url.pathname);
    if (promoMatch && method === 'POST') {
      h.seenPromotions.push({
        importId: decodeURIComponent(promoMatch[1]),
        auth: req.headers().authorization,
        body: req.postDataJSON() as Record<string, unknown>,
      });
      await fulfillAnswer(route, h.promotions, 'promoteCarrierStatementImport', h.problems);
      return;
    }
    if (url.pathname === '/api/v1/carrier-accounts/options' && method === 'GET') {
      if (h.optionsFailure) {
        await fulfillAnswer(route, [h.optionsFailure], 'listCarrierAccountOptions', h.problems);
        return;
      }
      await route.fulfill({
        json: {
          data: [
            {
              id: ACCOUNT,
              carrier_code: 'GHN',
              alias: 'Kho chính',
              environment: 'production',
              permission_profile: 'OBSERVE',
              status: 'ACTIVE',
              warehouse_id: null,
            },
          ],
          meta: { correlation_id: 'corr-options', page: 1, page_size: 200 },
        },
      });
      return;
    }
    h.problems.push(`unexpected API request: ${method} ${url.pathname}${url.search}`);
    await route.fulfill({ status: 404, contentType: 'application/json', body: '{}' });
  });

  await page.goto(`${ORIGIN}/`);
  await page.evaluate((token) => {
    localStorage.setItem('shipde_token', token);
    localStorage.setItem(
      'shipde_user',
      JSON.stringify({ id: 'u-1', role: 'ACCOUNTANT', full_name: 'Kế toán' })
    );
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'shop-1', name: 'Shop mẫu' }));
  }, TOKEN);
  await page.addScriptTag({ content: script });
}

const uploadRegion = (page: Page) =>
  page.getByRole('region', { name: 'Tải lên bảng kê hãng (CSV mẫu v1)' });
const historyRegion = (page: Page) => page.getByRole('region', { name: 'Lịch sử bảng kê' });

async function submitUpload(page: Page, fileName = 'bang-ke.csv'): Promise<void> {
  const card = uploadRegion(page);
  await card.getByLabel('Tài khoản hãng', { exact: true }).selectOption(ACCOUNT);
  await card.getByLabel('Tệp bảng kê').setInputFiles({
    name: fileName,
    mimeType: 'text/csv',
    buffer: Buffer.from('waybill,batch_ref\nWB001,LOT-01\n', 'utf8'),
  });
  const submit = card.getByRole('button', { name: 'Tải lên kiểm tra' });
  await expect(submit).toBeEnabled();
  await submit.click();
}

test.beforeAll(async () => {
  await ensureBundle();
});

let h: Harness;
test.beforeEach(() => {
  h = {
    uploads: [],
    listImports: [],
    getImports: [],
    validations: [],
    issuePages: [],
    periods: [],
    promotions: [],
    seenPeriods: [],
    seenPromotions: [],
    allowedStatuses: [],
    allowedFailures: [],
    problems: [],
  };
});

test.afterEach(async ({ page }) => {
  expect(h.problems).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
});

test('AC-IMP-04-26/27: BLOCKED shows no write while preserving validation report/issues; STAGED requires confirmation of period/account/revision/options and promotes (201) with axe-core clean', async ({
  page,
}) => {
  h.uploads = [
    {
      status: 201,
      json: { data: makeImportPayload('BLOCKED'), meta: { correlation_id: 'corr-up-blocked' } },
    },
    {
      status: 201,
      json: {
        data: makeImportPayload('STAGED', { id: IMPORT_1, revision: 2 }),
        meta: { correlation_id: 'corr-up-staged' },
      },
    },
  ];
  h.validations = [
    { status: 200, json: ok(blockedReport(), 'corr-val-blocked') },
    { status: 200, json: ok(stagedReport({ import_id: IMPORT_1 }), 'corr-val-staged') },
  ];
  h.issuePages = [
    { status: 200, json: ok(blockedIssuesPage1(), 'corr-iss-blocked') },
    { status: 200, json: ok(stagedIssuesPage({ import_id: IMPORT_1 }), 'corr-iss-staged') },
  ];
  h.periods = [
    periodsReply([
      makePeriod(PERIOD_OPEN_1, 'OPEN', '2026-12-01', '2026-12-15'),
      makePeriod(PERIOD_CLOSED_1, 'CLOSED', '2026-11-01', '2026-11-30'),
    ]),
  ];
  h.promotions = [promotionReply(201, {}, 'corr-promo-201')];

  await openPage(page, h);
  await submitUpload(page, 'bang-ke-blocked.csv');

  // BLOCKED: no write button, validation report & issues preserved, zero period/promotion requests.
  const blockedNotice = page.getByTestId('promotion-blocked-notice');
  await expect(blockedNotice).toBeVisible();
  await expect(blockedNotice.getByRole('button')).toHaveCount(0);
  await expect(page.getByTestId('promotion-open-dialog')).toHaveCount(0);
  await expect(page.getByTestId('validation-headline-risk')).toBeVisible();
  await expect(page.getByTestId('validation-issues-table')).toBeVisible();
  expect(h.seenPeriods).toHaveLength(0);
  expect(h.seenPromotions).toHaveLength(0);

  // STAGED: no period fetch until operator clicks promote CTA.
  await submitUpload(page, 'bang-ke-staged.csv');
  await expect(page.getByTestId('statement-promotion-section')).toBeVisible();
  await expect(page.getByTestId('validation-headline-warn')).toBeVisible();
  expect(h.seenPeriods).toHaveLength(0);

  await page.getByTestId('promotion-open-dialog').click();
  const dialog = page.getByTestId('statement-promotion-dialog');
  await expect(dialog).toBeVisible();
  await expect.poll(() => h.seenPeriods.length).toBe(1);
  expect(h.seenPeriods[0].params).toEqual({
    carrier_account_id: ACCOUNT,
    page: '1',
    page_size: '200',
  });
  expect(h.seenPeriods[0].auth).toBe(`Bearer ${TOKEN}`);

  // Only OPEN period is selectable; CLOSED period is excluded and noted.
  const select = dialog.getByTestId('promotion-period-select');
  await expect(select).toBeVisible();
  const optionsText = await select.locator('option').allTextContents();
  expect(optionsText.some((t) => t.includes('01/12/2026 – 15/12/2026'))).toBe(true);
  expect(optionsText.some((t) => t.includes('01/11/2026'))).toBe(false);
  await expect(dialog.getByTestId('promotion-closed-periods-note')).toContainText('1');

  // Confirmation summary shows account, revision, totals, and supersede options.
  await expect(dialog.getByTestId('promotion-summary-account')).toContainText(ACCOUNT);
  await expect(dialog.getByTestId('promotion-summary-revision')).toContainText('Bản 2');
  await expect(dialog.getByTestId('promotion-options-summary')).toContainText(
    'Thay thế bản cũ hơn'
  );

  // Cannot submit without selecting period & ticking confirmation checkbox.
  const submitBtn = dialog.getByTestId('promotion-confirm-submit');
  await expect(submitBtn).toBeDisabled();
  await select.selectOption(PERIOD_OPEN_1);
  await expect(submitBtn).toBeEnabled();
  await submitBtn.click();
  await expect(dialog.getByTestId('promotion-confirm-required')).toBeVisible();
  expect(h.seenPromotions).toHaveLength(0);

  // Accessibility check while dialog is open.
  const dialogAxe = await new AxeBuilder({ page })
    .include('dialog[open], [role="dialog"]')
    .analyze();
  expect(dialogAxe.violations).toEqual([]);

  // Tick confirmation checkbox and submit.
  await dialog.getByTestId('promotion-confirm-checkbox').check();
  await submitBtn.click();

  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId('promotion-created')).toBeVisible();
  await expect(page.getByTestId('promotion-result')).toContainText('corr-promo-201');
  await expect(page.getByTestId('promoted-batch')).toHaveCount(2);
  await expect(page.getByTestId('promotion-result')).toContainText('Tạo mới');
  await expect(page.getByTestId('promotion-result')).toContainText('Thay thế bản cũ');
  await expect(page.getByTestId('promotion-raw-file')).toContainText(RAW_FILE_ID);

  expect(h.seenPromotions).toEqual([
    {
      importId: IMPORT_1,
      auth: `Bearer ${TOKEN}`,
      body: { period_id: PERIOD_OPEN_1 },
    },
  ]);

  const resultAxe = await new AxeBuilder({ page }).include('main').analyze();
  expect(resultAxe.violations).toEqual([]);
});

test('AC-IMP-04-27: History reopened STAGED revision promotes with 200 duplicate replay and preserves history list', async ({
  page,
}) => {
  h.listImports = [
    {
      status: 200,
      json: {
        data: {
          items: [makeSummaryPayload('STAGED', { id: IMPORT_1, revision: 2 })],
          next_cursor: null,
        },
        meta: { correlation_id: 'corr-hist-1' },
      },
    },
  ];
  h.getImports = [
    {
      status: 200,
      json: {
        data: makeImportPayload('STAGED', { id: IMPORT_1, revision: 2 }),
        meta: { correlation_id: 'corr-open-1' },
      },
    },
  ];
  h.periods = [periodsReply([makePeriod(PERIOD_OPEN_1, 'OPEN', '2026-12-01', '2026-12-15')])];
  h.promotions = [promotionReply(200, {}, 'corr-replay-200')];

  await openPage(page, h);
  const hist = historyRegion(page);
  await hist.getByRole('combobox', { name: 'Tài khoản hãng' }).selectOption(ACCOUNT);
  await expect(hist.getByTestId('history-row')).toHaveCount(1);

  await hist.getByRole('button', { name: 'Mở bản 2' }).click();
  await expect(hist.getByTestId('statement-promotion-section')).toBeVisible();

  await hist.getByTestId('promotion-open-dialog').click();
  const dialog = page.getByTestId('statement-promotion-dialog');
  await dialog.getByTestId('promotion-period-select').selectOption(PERIOD_OPEN_1);
  await dialog.getByTestId('promotion-confirm-checkbox').check();
  await dialog.getByTestId('promotion-confirm-submit').click();

  await expect(hist.getByTestId('promotion-replay')).toBeVisible();
  await expect(hist.getByTestId('promotion-replay')).toContainText(
    'đã được chuyển vào kỳ đối soát này trước đó'
  );
  await expect(hist.getByTestId('history-row')).toHaveCount(1);
  expect(h.seenPromotions).toHaveLength(1);
});

test('AC-IMP-04-28: closed period (409 PERIOD_CLOSED) refreshes open periods, wrong response identity fails closed, and unknown outcome never auto-retries', async ({
  page,
}) => {
  h.allowedStatuses.push(409, 503);
  h.uploads = [
    {
      status: 201,
      json: { data: makeImportPayload('STAGED'), meta: { correlation_id: 'corr-up-1' } },
    },
  ];
  h.validations = [{ status: 200, json: ok(stagedReport({ import_id: IMPORT_1 }), 'corr-val-1') }];
  h.issuePages = [
    { status: 200, json: ok(stagedIssuesPage({ import_id: IMPORT_1 }), 'corr-iss-1') },
  ];
  h.periods = [
    periodsReply(
      [
        makePeriod(PERIOD_OPEN_1, 'OPEN', '2026-12-01', '2026-12-15'),
        makePeriod(PERIOD_OPEN_2, 'OPEN', '2026-12-16', '2026-12-31'),
      ],
      'corr-p-initial'
    ),
    periodsReply(
      [
        makePeriod(PERIOD_OPEN_1, 'CLOSED', '2026-12-01', '2026-12-15'),
        makePeriod(PERIOD_OPEN_2, 'OPEN', '2026-12-16', '2026-12-31'),
      ],
      'corr-p-refreshed'
    ),
  ];
  h.promotions = [
    // 1. 409 PERIOD_CLOSED on PERIOD_OPEN_1
    errorReply(409, 'PERIOD_CLOSED', 'corr-closed-409'),
    // 2. 503 unknown outcome on PERIOD_OPEN_2 (must NOT auto-retry)
    errorReply(503, 'INTERNAL_ERROR', 'corr-unknown-503'),
    // 3. Explicit manual retry returns wrong period_id identity -> fails closed
    promotionReply(201, { period_id: PERIOD_OPEN_1 }, 'corr-wrong-id'),
  ];

  await openPage(page, h);
  await submitUpload(page);
  await page.getByTestId('promotion-open-dialog').click();

  const dialog = page.getByTestId('statement-promotion-dialog');
  await dialog.getByTestId('promotion-period-select').selectOption(PERIOD_OPEN_1);
  await dialog.getByTestId('promotion-confirm-checkbox').check();
  await dialog.getByTestId('promotion-confirm-submit').click();

  // Closed period alert + automatic period-list refresh removing PERIOD_OPEN_1.
  await expect(dialog.getByTestId('promotion-conflict-PERIOD_CLOSED')).toContainText(
    'Kỳ đối soát đã đóng'
  );
  await expect(dialog.getByTestId('promotion-conflict-PERIOD_CLOSED')).toContainText(
    'corr-closed-409'
  );
  await expect.poll(() => h.seenPeriods.length).toBe(2);
  const refreshedOptions = await dialog
    .getByTestId('promotion-period-select')
    .locator('option')
    .allTextContents();
  expect(refreshedOptions.some((t) => t.includes('01/12/2026'))).toBe(false);
  expect(refreshedOptions.some((t) => t.includes('16/12/2026'))).toBe(true);

  // Select PERIOD_OPEN_2, re-confirm, hit 503 -> unknown, ZERO auto-retry.
  await dialog.getByTestId('promotion-period-select').selectOption(PERIOD_OPEN_2);
  await dialog.getByTestId('promotion-confirm-checkbox').check();
  await dialog.getByTestId('promotion-confirm-submit').click();

  await expect(dialog.getByTestId('promotion-unknown')).toContainText('Chưa rõ kết quả chuyển');
  await expect(dialog.getByTestId('promotion-unknown')).toContainText('corr-unknown-503');
  await page.waitForTimeout(120);
  expect(h.seenPromotions).toHaveLength(2);
  // Period selector is frozen on PERIOD_OPEN_2 while unknown retry is active.
  await expect(dialog.getByTestId('promotion-period-select')).toBeDisabled();

  // Manual retry hits wrong period_id identity -> fails closed, no success shown, no retry button.
  await dialog.getByTestId('promotion-confirm-submit').click();
  await expect(dialog.getByTestId('promotion-identity-mismatch')).toContainText(
    'không khớp danh tính'
  );
  await expect(dialog.getByTestId('promotion-identity-mismatch')).toContainText('corr-wrong-id');
  await expect(page.getByTestId('promotion-result')).toHaveCount(0);
  await expect(dialog.getByTestId('promotion-confirm-submit')).toHaveCount(0);
  expect(h.seenPromotions).toHaveLength(3);
  expect(h.seenPromotions[2].body).toEqual({ period_id: PERIOD_OPEN_2 });
});

test('AC-IMP-04-28/29: 403 on period list enables manual UUID fallback; 403 on promotion locks write; stale revision and cross-tab session replacement drop in-flight answers; 401 clears session on sign-in click', async ({
  page,
}) => {
  h.allowedStatuses.push(401, 403);
  h.allowedFailures.push('net::ERR_ABORTED');

  let releaseSlowPromo!: () => void;
  const slowPromoGate = new Promise<void>((done) => {
    releaseSlowPromo = done;
  });

  h.listImports = [
    {
      status: 200,
      json: {
        data: {
          items: [
            makeSummaryPayload('STAGED', { id: IMPORT_2, revision: 3 }),
            makeSummaryPayload('STAGED', { id: IMPORT_1, revision: 2 }),
          ],
          next_cursor: null,
        },
        meta: { correlation_id: 'corr-list' },
      },
    },
  ];
  h.getImports = [
    {
      status: 200,
      json: {
        data: makeImportPayload('STAGED', { id: IMPORT_2, revision: 3 }),
        meta: { correlation_id: 'corr-open-3' },
      },
    },
    {
      status: 200,
      json: {
        data: makeImportPayload('STAGED', { id: IMPORT_1, revision: 2 }),
        meta: { correlation_id: 'corr-open-2' },
      },
    },
  ];
  h.periods = [
    // First open (rev 3): 403 on period list -> manual UUID fallback
    errorReply(403, 'FORBIDDEN', 'corr-p-403'),
    // Second open (rev 2): valid open period
    periodsReply([makePeriod(PERIOD_OPEN_1, 'OPEN', '2026-12-01', '2026-12-15')], 'corr-p-rev2'),
  ];
  h.promotions = [
    // Rev 3 manual UUID -> 403 revoked reconciliation:import_settlement_bank
    errorReply(403, 'FORBIDDEN', 'corr-promo-403'),
    // Rev 2 -> slow POST interrupted by cross-tab storage event
    async (route) => {
      await slowPromoGate;
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          data: makePromotionData({ import_id: IMPORT_1, revision: 2 }),
          meta: { correlation_id: 'corr-stale-tab' },
        }),
      });
    },
  ];

  await openPage(page, h);
  const hist = historyRegion(page);
  await hist.getByRole('combobox', { name: 'Tài khoản hãng' }).selectOption(ACCOUNT);

  // Open rev 3: GET /audit-periods returns 403 -> manual UUID input shown -> POST returns 403 -> locked.
  await hist.getByRole('button', { name: 'Mở bản 3' }).click();
  await hist.getByTestId('promotion-open-dialog').click();
  const dialog = page.getByTestId('statement-promotion-dialog');
  const deniedPeriods = dialog.getByTestId('promotion-periods-forbidden');
  await expect(deniedPeriods).toContainText(
    'Bạn cần quyền xem danh sách kỳ đối soát. Nếu có quyền nhập bảng kê đối soát, bạn vẫn có thể nhập mã kỳ đang mở của tài khoản hãng này.'
  );
  await expect(deniedPeriods).not.toContainText(
    /reconciliation:(?:run_review_audit|import_settlement_bank)/
  );
  await dialog.getByTestId('promotion-manual-period-input').fill(PERIOD_OPEN_1);
  await dialog.getByTestId('promotion-confirm-checkbox').check();
  await dialog.getByTestId('promotion-confirm-submit').click();
  await expect(dialog.getByTestId('promotion-forbidden')).toContainText(
    'reconciliation:import_settlement_bank'
  );
  await expect(dialog.getByTestId('promotion-confirm-submit')).toHaveCount(0);
  await dialog.getByTestId('promotion-dialog-cancel').click();
  await expect(hist.getByTestId('promotion-banner-forbidden')).toBeVisible();
  await expect(hist.getByTestId('promotion-open-dialog')).toHaveCount(0);

  // Switch to rev 2: fresh promotion section, start slow POST, replace session from another tab.
  await hist.getByRole('button', { name: 'Mở bản 2' }).click();
  await expect(hist.getByTestId('promotion-open-dialog')).toBeVisible();
  await hist.getByTestId('promotion-open-dialog').click();
  const dialog2 = page.getByTestId('statement-promotion-dialog');
  await dialog2.getByTestId('promotion-period-select').selectOption(PERIOD_OPEN_1);
  await dialog2.getByTestId('promotion-confirm-checkbox').check();
  await dialog2.getByTestId('promotion-confirm-submit').click();
  await expect.poll(() => h.seenPromotions.length).toBe(2);

  await page.evaluate((oldTok) => {
    localStorage.setItem('shipde_token', 'newer-tab-token');
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'shipde_token',
        oldValue: oldTok,
        newValue: 'newer-tab-token',
      })
    );
  }, TOKEN);

  await expect(dialog2.getByTestId('promotion-replaced')).toBeVisible();
  releaseSlowPromo();
  await page.waitForTimeout(80);
  await expect(page.getByTestId('promotion-result')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-tab-token');
  await dialog2.getByTestId('promotion-dialog-cancel').click();
  await expect(dialog2).toHaveCount(0);

  // Restore token and verify 401 SESSION_INVALID clears stored auth on sign-in click.
  await page.evaluate((tok) => localStorage.setItem('shipde_token', tok), TOKEN);
  h.uploads = [
    {
      status: 201,
      json: { data: makeImportPayload('STAGED'), meta: { correlation_id: 'corr-up-401' } },
    },
  ];
  h.validations = [
    { status: 200, json: ok(stagedReport({ import_id: IMPORT_1 }), 'corr-val-401') },
  ];
  h.issuePages = [
    { status: 200, json: ok(stagedIssuesPage({ import_id: IMPORT_1 }), 'corr-iss-401') },
  ];
  h.periods = [periodsReply([makePeriod(PERIOD_OPEN_1, 'OPEN', '2026-12-01', '2026-12-15')])];
  h.promotions = [errorReply(401, 'SESSION_INVALID', 'corr-promo-401', { next_action: 'LOGIN' })];

  await submitUpload(page, 'bang-ke-401.csv');
  await page
    .getByTestId('statement-promotion-section')
    .first()
    .getByTestId('promotion-open-dialog')
    .click();
  const dialog3 = page.getByTestId('statement-promotion-dialog');
  await dialog3.getByTestId('promotion-period-select').selectOption(PERIOD_OPEN_1);
  await dialog3.getByTestId('promotion-confirm-checkbox').check();
  await dialog3.getByTestId('promotion-confirm-submit').click();
  const expired = dialog3.getByTestId('promotion-session');
  await expect(expired).toContainText('Phiên đăng nhập đã hết hạn');
  await expect(expired).toContainText('corr-promo-401');
  await expired.getByRole('link', { name: 'Đăng nhập lại' }).click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  const stored = await page.evaluate(() =>
    ['shipde_token', 'shipde_user', 'shipde_merchant'].map((k) => localStorage.getItem(k))
  );
  expect(stored).toEqual([null, null, null]);
});

test('AC-IMP-04-26: StatementResult batches and row issues stay readable at 390px mobile and 1440px desktop without overlapping amounts or headers', async ({
  page,
}) => {
  h.uploads = [
    {
      status: 201,
      json: {
        data: makeImportPayload('BLOCKED'),
        meta: { correlation_id: 'corr-responsive-blocked' },
      },
    },
  ];
  h.validations = [{ status: 200, json: ok(blockedReport(), 'corr-val-responsive') }];
  h.issuePages = [{ status: 200, json: ok(blockedIssuesPage1(), 'corr-iss-responsive') }];

  await page.setViewportSize({ width: 390, height: 844 });
  await openPage(page, h);
  await submitUpload(page, 'bang-ke-responsive.csv');

  const result = page.getByTestId('statement-result');
  await expect(result).toBeVisible();
  const reference = result.getByText('corr-responsive-blocked', { exact: true });
  await expect(reference).toBeHidden();
  await result.getByText('Chi tiết kỹ thuật').click();
  await expect(reference).toBeVisible();
  await expect(
    uploadRegion(page).getByText('bang-ke-responsive.csv', { exact: true })
  ).toBeVisible();

  // Mobile 390px: stacked cards replace the wide tables with unambiguous VND labels and zero overflow.
  const mobileBatches = result.getByTestId('statement-batches-mobile');
  const mobileIssues = result.getByTestId('statement-issues-mobile');
  await expect(mobileBatches).toBeVisible();
  await expect(result.getByTestId('statement-batches-table')).toBeHidden();
  await expect(mobileBatches.getByTestId('statement-batch-card')).toHaveCount(2);
  await expect(mobileBatches).toContainText('LOT-01');
  await expect(mobileBatches).toContainText('COD cộng dòng');
  await expect(mobileBatches).toContainText('1.500.000 ₫');
  await expect(mobileBatches).toContainText('COD hãng khai');
  await expect(mobileBatches).toContainText('1.400.000 ₫');
  await expect(mobileBatches).toContainText('Phí cộng dòng');
  await expect(mobileBatches).toContainText('45.000 ₫');
  await expect(mobileBatches).toContainText('Phí hãng khai');

  await expect(mobileIssues).toBeVisible();
  await expect(result.getByTestId('statement-issues-table')).toBeHidden();
  await expect(mobileIssues.getByTestId('statement-issue-card')).toHaveCount(1);
  await expect(mobileIssues).toContainText('Dòng');
  await expect(mobileIssues).toContainText('Cột');
  await expect(mobileIssues).toContainText('Tiền thu hộ (COD)');
  await expect(mobileIssues).toContainText('cod_vnd');
  await expect(mobileIssues).toContainText('Số tiền không phải số nguyên VND hợp lệ');
  await expect(mobileIssues).toContainText('Chặn');

  const mobileLayout = await page.evaluate(() => {
    const overflowX = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const dlOverlaps: string[] = [];
    for (const sel of [
      '[data-testid="statement-batch-card"]',
      '[data-testid="statement-issue-card"]',
    ]) {
      for (const card of document.querySelectorAll(sel)) {
        const cardRect = card.getBoundingClientRect();
        let prevBottom = -Infinity;
        for (const row of card.querySelectorAll('dl > div')) {
          const r = row.getBoundingClientRect();
          if (r.top < prevBottom - 1) dlOverlaps.push(`${sel}:row-vertical-overlap`);
          prevBottom = r.bottom;
          const dt = row.querySelector('dt')?.getBoundingClientRect();
          const dd = row.querySelector('dd')?.getBoundingClientRect();
          if (dt && dd) {
            const sideBySide = Math.abs(dt.top - dd.top) < 8;
            if (sideBySide && dd.left < dt.right + 4) {
              dlOverlaps.push(`${sel}:dt-dd-horizontal-collision`);
            }
            if (!sideBySide && dd.top < dt.bottom - 1) {
              dlOverlaps.push(`${sel}:dt-dd-vertical-overlap`);
            }
            if (dd.right > cardRect.right + 1) {
              dlOverlaps.push(`${sel}:dd-overflows-card`);
            }
          }
        }
      }
    }
    return { overflowX, dlOverlaps };
  });
  expect(mobileLayout.overflowX).toBeLessThanOrEqual(2);
  expect(mobileLayout.dlOverlaps).toEqual([]);

  const mobileAxe = await new AxeBuilder({ page }).include('main').analyze();
  expect(mobileAxe.violations).toEqual([]);

  // Desktop 1440px: semantic tables stay visible with separated headers and integer VND columns.
  await page.setViewportSize({ width: 1440, height: 900 });
  const desktopBatches = result.getByTestId('statement-batches-table');
  const desktopIssues = result.getByTestId('statement-issues-table');
  await expect(desktopBatches).toBeVisible();
  await expect(mobileBatches).toBeHidden();
  await expect(desktopIssues).toBeVisible();
  await expect(mobileIssues).toBeHidden();
  await expect(desktopBatches.getByTestId('statement-batch')).toHaveCount(2);
  await expect(desktopIssues.getByTestId('statement-issue')).toHaveCount(1);

  const desktopLayout = await page.evaluate(() => {
    const overflowX = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const tableOverlaps: string[] = [];
    for (const tableSel of [
      '[data-testid="statement-batches-table"]',
      '[data-testid="statement-issues-table"]',
    ]) {
      const table = document.querySelector(tableSel);
      if (!table) {
        tableOverlaps.push(`${tableSel}:missing`);
        continue;
      }
      for (const tr of table.querySelectorAll('tr')) {
        const cells = [...tr.querySelectorAll('th, td')].map((el) => el.getBoundingClientRect());
        for (let i = 1; i < cells.length; i += 1) {
          if (cells[i].left < cells[i - 1].right - 0.5) {
            tableOverlaps.push(`${tableSel}:col-${i - 1}-${i}-overlap`);
          }
        }
      }
    }
    return { overflowX, tableOverlaps };
  });
  expect(desktopLayout.overflowX).toBeLessThanOrEqual(2);
  expect(desktopLayout.tableOverlaps).toEqual([]);

  const desktopAxe = await new AxeBuilder({ page }).include('main').analyze();
  expect(desktopAxe.violations).toEqual([]);
});

test('History accepts a typed account on Enter when the scoped picker is unavailable', async ({
  page,
}) => {
  h.allowedStatuses.push(403);
  h.optionsFailure = errorReply(403, 'FORBIDDEN', 'corr-picker');
  h.listImports = [
    async (route) => {
      expect(new URL(route.request().url()).searchParams.get('carrier_account_id')).toBe(ACCOUNT);
      await route.fulfill({
        json: { data: { items: [], next_cursor: null }, meta: { correlation_id: 'corr-empty' } },
      });
    },
  ];
  await openPage(page, h);
  const history = historyRegion(page);
  await expect(history.getByText('corr-picker', { exact: true })).toBeHidden();
  await history.getByText('Chi tiết kỹ thuật').click();
  await expect(history.getByText('corr-picker', { exact: true })).toBeVisible();
  const input = history.getByRole('textbox', { name: 'Tài khoản hãng' });
  await input.fill(ACCOUNT);
  await input.press('Enter');
  await expect(history.getByTestId('history-empty')).toBeVisible();
  await history.getByRole('button', { name: 'Xóa lọc' }).click();
  await expect(history.getByTestId('history-empty')).toHaveCount(0);
  await expect(input).toHaveValue('');
});

test('event audit 08/12: a double activation of "Mở bản" and "Xem thêm" sends one read each', async ({
  page,
}) => {
  let listReads = 0;
  let openReads = 0;
  const page1 = {
    items: [makeSummaryPayload('STAGED', { id: IMPORT_1, revision: 2 })],
    next_cursor: 'cursor-2',
  };
  const page2 = {
    items: [makeSummaryPayload('BLOCKED', { id: IMPORT_2, revision: 1 })],
    next_cursor: null,
  };
  h.listImports = [
    async (route) => {
      listReads += 1;
      const more = new URL(route.request().url()).searchParams.has('cursor');
      await route.fulfill({
        json: { data: more ? page2 : page1, meta: { correlation_id: 'corr-hist' } },
      });
    },
  ];
  h.getImports = [
    async (route) => {
      openReads += 1;
      await route.fulfill({
        json: {
          data: makeImportPayload('STAGED', { id: IMPORT_1, revision: 2 }),
          meta: { correlation_id: 'corr-open' },
        },
      });
    },
  ];
  await openPage(page, h);
  const hist = historyRegion(page);
  await hist.getByRole('combobox', { name: 'Tài khoản hãng' }).selectOption(ACCOUNT);
  await expect(hist.getByTestId('history-row')).toHaveCount(1);
  const twice = (button: HTMLButtonElement) => {
    button.click();
    button.click();
  };
  await hist.getByTestId('history-more').evaluate(twice);
  await expect(hist.getByTestId('history-row')).toHaveCount(2);
  expect(listReads).toBe(2);
  await page.setViewportSize({ width: 390, height: 844 });
  await hist.getByRole('radio', { name: 'Bị chặn 1' }).check();
  await expect(hist.getByTestId('history-row')).toHaveCount(1);
  await expect(hist.getByRole('button', { name: 'Mở bản 1' })).toBeVisible();
  expect(
    await hist.getByTestId('history-row').evaluate((row) => getComputedStyle(row).display)
  ).toBe('grid');
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth
    )
  ).toBeLessThanOrEqual(1);
  await hist.getByRole('button', { name: 'Bỏ lọc Trạng thái các bản đã tải: Bị chặn' }).click();
  await expect(hist.getByTestId('history-row')).toHaveCount(2);
  expect(listReads).toBe(2);
  await hist.getByRole('button', { name: 'Mở bản 2' }).evaluate(twice);
  await expect(hist.getByTestId('statement-promotion-section')).toBeVisible();
  expect(openReads).toBe(1);
});
