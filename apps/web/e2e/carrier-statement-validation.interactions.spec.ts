import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import {
  ACCOUNT,
  blockedIssuesPage1,
  blockedIssuesPage2,
  blockedReport,
  emptyIssuesPage,
  IMPORT,
  ok,
  stagedIssuesPage,
  stagedReport,
} from '../src/tests/carrier-statement-validation-fixture';
import { contractErrors } from './openapi-response';

// FEAT-IMP-02 Slice B1 + B2 (AC-IMP-02-09…16, D13–D21): real CarrierStatementsPage + AuthProvider
// bundled with bun build against stubbed carrier statement upload, validation report, and paged
// issue-line endpoints. Every on-contract stub is checked against docs/product-spec/contracts/openapi.yaml.
// Fails on page errors, console errors, foreign/unexpected requests, undeclared HTTP 4xx/5xx,
// failed requests not allowed by the test, and any echoed server diagnostic text.
const ORIGIN = 'http://carrier-statement-validation.test';
const UPLOAD_PATH = '/api/v1/carrier-statements/imports';
const UPLOAD_OPERATION = 'importCarrierStatement';
const VALIDATION_OPERATION = 'getCarrierStatementValidation';
const VALIDATION_ISSUES_OPERATION = 'listCarrierStatementValidationIssues';
const IMPORT_2 = '33333333-3333-4333-8333-333333333333';
const CREATED_BY = '44444444-4444-4444-8444-444444444444';
const TOKEN = `e30.${Buffer.from(JSON.stringify({ exp: 4102444800 })).toString('base64')}.x`;
const SERVER_TEXT = 'SERVER-DIAGNOSTIC-SECRET-TEXT';
const VALIDATION_PATH_RE = /^\/api\/v1\/carrier-statements\/imports\/([^/]+)\/validation$/;
const VALIDATION_ISSUES_PATH_RE =
  /^\/api\/v1\/carrier-statements\/imports\/([^/]+)\/validation\/issues$/;

interface StubReply {
  status: number;
  json?: unknown;
  body?: string;
  contentType?: string;
  headers?: Record<string, string>;
  /** Off-contract on purpose: skips OpenAPI response validation. */
  offContract?: boolean;
}

type Answer = StubReply | 'drop' | ((route: Route) => Promise<void> | void);

interface SeenUpload {
  auth: string | undefined;
  body: Record<string, unknown>;
}

interface SeenValidation {
  importId: string;
  search: string;
  auth: string | undefined;
  postData: string | null;
}

interface SeenIssuePage {
  importId: string;
  search: string;
  params: Record<string, string>;
  auth: string | undefined;
  postData: string | null;
}

interface Harness {
  uploads: Answer[];
  validations: Answer[];
  issuePages: Answer[];
  seenUploads: SeenUpload[];
  seenValidations: SeenValidation[];
  seenIssuePages: SeenIssuePage[];
  allowedStatuses: number[];
  allowedFailures: string[];
  problems: string[];
}

function makeUploadPayload(
  status: 'STAGED' | 'BLOCKED',
  over: Record<string, unknown> = {}
): Record<string, unknown> {
  return {
    id: IMPORT,
    carrier_account_id: ACCOUNT,
    revision: 2,
    status,
    file_name: 'bang-ke.csv',
    file_size_bytes: 128,
    file_sha256: 'a'.repeat(64),
    mapping_version: 1,
    normalization_version: 1,
    line_count: status === 'BLOCKED' ? 9 : 3,
    error_line_count: status === 'BLOCKED' ? 1 : 0,
    warning_line_count: status === 'BLOCKED' ? 6 : 1,
    batches: [
      {
        batch_ref: 'B01',
        line_count: status === 'BLOCKED' ? 9 : 3,
        cod_total_vnd: 500_000,
        fee_total_vnd: 45_000,
        declared_cod_total_vnd: status === 'BLOCKED' ? 400_000 : 500_000,
        declared_fee_total_vnd: 45_000,
        control_status: status === 'BLOCKED' ? 'MISMATCH' : 'MATCHED',
      },
    ],
    issues:
      status === 'BLOCKED'
        ? [
            { row_number: 4, field: 'cod_vnd', code: 'INVALID_AMOUNT', severity: 'BLOCKING' },
            {
              row_number: 2,
              field: 'charged_weight_g',
              code: 'DATA_INCOMPLETE',
              severity: 'WARNING',
            },
          ]
        : [
            {
              row_number: 3,
              field: 'charged_weight_g',
              code: 'DATA_INCOMPLETE',
              severity: 'WARNING',
            },
          ],
    issues_truncated: false,
    created_by: CREATED_BY,
    created_at: '2026-12-04T08:00:00.000Z',
    ...over,
  };
}

const uploadReply = (
  httpStatus: 200 | 201,
  importStatus: 'STAGED' | 'BLOCKED',
  over: Record<string, unknown> = {},
  correlationId = `corr-up-${httpStatus}`
): StubReply => ({
  status: httpStatus,
  json: {
    data: makeUploadPayload(importStatus, over),
    meta: { correlation_id: correlationId },
  },
});

const validationOk = (
  data: Record<string, unknown>,
  correlationId = 'corr-val-200'
): StubReply => ({
  status: 200,
  json: ok(data, correlationId),
});

const issuesOk = (data: Record<string, unknown>, correlationId = 'corr-issues-200'): StubReply => ({
  status: 200,
  json: ok(data, correlationId),
});

const errorReply = (
  status: number,
  code: string,
  correlationId: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {}
): StubReply => ({
  status,
  headers,
  json: {
    error: {
      code,
      message: SERVER_TEXT,
      retryable: status === 503,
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
  const globalsRaw = readFileSync(resolve(webRoot, 'src/app/globals.css'), 'utf8');
  const css = globalsRaw.replace(/@import[^;]+;/g, '');
  const cacheDir = resolve(webRoot, 'node_modules', '.cache');
  mkdirSync(cacheDir, { recursive: true });
  const entry = resolve(
    cacheDir,
    `carrier-statement-validation-entry-${process.pid}-${Date.now()}.tsx`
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

async function openPage(page: Page, h: Harness, opts: { signedIn?: boolean } = {}): Promise<void> {
  const { bundleScript: script, tokenCss: css } = await ensureBundle();
  const signedIn = opts.signedIn ?? true;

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

  // Catch-all registered first so any foreign or unstubbed request fails closed without hitting the network.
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
      h.seenUploads.push({
        auth: req.headers().authorization,
        body: req.postDataJSON() as Record<string, unknown>,
      });
      await fulfillAnswer(route, h.uploads, UPLOAD_OPERATION, h.problems);
      return;
    }
    const validationMatch = VALIDATION_PATH_RE.exec(url.pathname);
    if (validationMatch && method === 'GET') {
      h.seenValidations.push({
        importId: decodeURIComponent(validationMatch[1]),
        search: url.search,
        auth: req.headers().authorization,
        postData: req.postData(),
      });
      await fulfillAnswer(route, h.validations, VALIDATION_OPERATION, h.problems);
      return;
    }
    const issuesMatch = VALIDATION_ISSUES_PATH_RE.exec(url.pathname);
    if (issuesMatch && method === 'GET') {
      h.seenIssuePages.push({
        importId: decodeURIComponent(issuesMatch[1]),
        search: url.search,
        params: Object.fromEntries(url.searchParams.entries()),
        auth: req.headers().authorization,
        postData: req.postData(),
      });
      await fulfillAnswer(route, h.issuePages, VALIDATION_ISSUES_OPERATION, h.problems);
      return;
    }
    if (url.pathname === '/api/v1/carrier-accounts/options' && method === 'GET') {
      // The upload card's carrier account picker (safe options list).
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
  if (signedIn) {
    await page.evaluate((token) => {
      localStorage.setItem('shipde_token', token);
      localStorage.setItem(
        'shipde_user',
        JSON.stringify({ id: 'u-1', role: 'ACCOUNTANT', full_name: 'Kế toán' })
      );
      localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'shop-1', name: 'Shop mẫu' }));
    }, TOKEN);
  }
  await page.addScriptTag({ content: script });
}

const uploadRegion = (page: Page) =>
  page.getByRole('region', { name: 'Tải lên bảng kê hãng (CSV mẫu v1)' });
const validationRegion = (page: Page) =>
  page.getByRole('region', { name: 'Kiểm tra trước khi dùng bảng kê' });

async function submitStatement(
  page: Page,
  fileName = 'bang-ke.csv',
  csv = 'waybill,batch_ref\nWB001,B01\n'
): Promise<void> {
  const card = uploadRegion(page);
  await card.getByLabel('Tài khoản hãng', { exact: true }).selectOption(ACCOUNT);
  await card.getByLabel('Tệp bảng kê').setInputFiles({
    name: fileName,
    mimeType: 'text/csv',
    buffer: Buffer.from(csv, 'utf8'),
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
    validations: [],
    issuePages: [],
    seenUploads: [],
    seenValidations: [],
    seenIssuePages: [],
    allowedStatuses: [],
    allowedFailures: [],
    problems: [],
  };
});

test.afterEach(async ({ page }) => {
  expect(h.problems).toEqual([]);
  await expect(page.getByText(SERVER_TEXT)).toHaveCount(0);
});

test('AC-IMP-02-09/12: BLOCKED upload fetches validation with loading state, renders blocking reasons and blocking-before-warning groups, and a second upload remounts for the new import', async ({
  page,
}) => {
  let releaseFirst!: () => void;
  const firstGate = new Promise<void>((done) => {
    releaseFirst = done;
  });
  const firstReport = validationOk(blockedReport(), 'corr-val-blocked');
  const secondReport = validationOk(stagedReport({ import_id: IMPORT_2 }), 'corr-val-staged');

  h.uploads = [
    uploadReply(201, 'BLOCKED', { id: IMPORT, file_name: 'bang-ke-blocked.csv' }, 'corr-up-1'),
    uploadReply(
      200,
      'STAGED',
      { id: IMPORT_2, revision: 3, file_name: 'bang-ke-warn.csv' },
      'corr-up-2'
    ),
  ];
  h.validations = [
    async (route) => {
      await firstGate;
      expect(contractErrors(VALIDATION_OPERATION, firstReport.status, firstReport.json)).toEqual(
        []
      );
      await route.fulfill({
        status: firstReport.status,
        contentType: 'application/json',
        body: JSON.stringify(firstReport.json),
      });
    },
    secondReport,
  ];
  h.issuePages = [
    issuesOk(blockedIssuesPage1(), 'corr-issues-blocked'),
    issuesOk(stagedIssuesPage({ import_id: IMPORT_2 }), 'corr-issues-staged'),
  ];

  await openPage(page, h);
  await expect(uploadRegion(page).getByRole('button', { name: 'Tải lên kiểm tra' })).toBeDisabled();
  await expect(validationRegion(page)).toHaveCount(0);
  expect(h.seenUploads).toHaveLength(0);
  expect(h.seenValidations).toHaveLength(0);

  await submitStatement(page, 'bang-ke-blocked.csv');
  await expect(page.getByTestId('statement-result')).toBeVisible();

  // Real GET fires for the uploaded import and shows loading state without a reload button yet.
  const panel = validationRegion(page);
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('status')).toContainText('Đang tải kết quả kiểm tra bảng kê');
  await expect(panel.getByRole('button', { name: /Tải lại|Đang tải/ })).toHaveCount(0);
  await expect.poll(() => h.seenValidations.length).toBe(1);
  expect(h.seenUploads[0]).toEqual({
    auth: `Bearer ${TOKEN}`,
    body: {
      carrier_account_id: ACCOUNT,
      file_name: 'bang-ke-blocked.csv',
      content: 'waybill,batch_ref\nWB001,B01\n',
    },
  });
  expect(h.seenValidations[0]).toEqual({
    importId: IMPORT,
    search: '',
    auth: `Bearer ${TOKEN}`,
    postData: null,
  });

  releaseFirst();
  await expect(panel.getByTestId('validation-loaded')).toBeVisible();

  // Headline and blocking reasons prove the statement cannot go forward.
  const headline = panel.getByTestId('validation-headline-risk');
  await expect(headline).toContainText('Không dùng được: bảng kê bị chặn');
  await expect(headline).toContainText('Không dữ liệu nào trong bảng kê này được dùng.');
  await expect(headline).not.toContainText('Sẵn sàng');
  await expect(panel.getByTestId('validation-reason')).toHaveText([
    'Có dòng lỗi chặn: thiếu hoặc sai giá trị bắt buộc.',
    'Có lô có tổng cộng dòng khác tổng hãng khai.',
  ]);
  await expect(panel.getByTestId('validation-unaccounted')).toHaveCount(0);

  // Line accounting and batch control summary.
  await expect(panel.getByTestId('validation-declared')).toHaveText('9');
  await expect(panel.getByTestId('validation-stored')).toHaveText('9');
  await expect(panel.getByTestId('validation-statuses')).toHaveText('2 / 6 / 1');
  await expect(panel.getByTestId('validation-blank')).toHaveText('1');
  await expect(panel.getByTestId('validation-batches')).toHaveText('1 / 1 / 0 (của 2)');

  // Blocking groups precede non-blocking (warning) groups and count remaining rows beyond 5.
  await expect(panel).toContainText('Vấn đề chặn: 1 vấn đề trên 1 dòng');
  await expect(panel).toContainText('Cảnh báo (không chặn): 8 vấn đề trên 7 dòng');
  const blockingRows = panel.getByTestId('validation-blocking');
  const warningRows = panel.getByTestId('validation-warning');
  await expect(blockingRows).toHaveCount(1);
  await expect(blockingRows.first()).toContainText('cod_vnd');
  await expect(blockingRows.first()).toContainText('Số tiền không phải số nguyên VND hợp lệ');
  await expect(blockingRows.first()).toContainText('4');
  await expect(warningRows).toHaveCount(2);
  await expect(warningRows.nth(0)).toContainText('charged_weight_g');
  await expect(warningRows.nth(0)).toContainText('Thiếu dữ liệu (chỉ cảnh báo)');
  await expect(warningRows.nth(0)).toContainText('2, 3, 4, 6, 7 và 2 dòng khác');
  await expect(warningRows.nth(1)).toContainText('waybill');
  await expect(warningRows.nth(1)).toContainText('Vận đơn lặp trong lô (chỉ cảnh báo)');
  await expect(warningRows.nth(1)).toContainText('9');

  const blockingBeforeWarning = await panel.evaluate((root) => {
    const b = root.querySelector('[data-testid="validation-blocking"]');
    const w = root.querySelector('[data-testid="validation-warning"]');
    return Boolean(b && w && (b.compareDocumentPosition(w) & Node.DOCUMENT_POSITION_FOLLOWING) > 0);
  });
  expect(blockingBeforeWarning).toBe(true);
  await expect(panel.getByRole('button', { name: 'Tải lại' })).toBeEnabled();

  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations).toEqual([]);

  // A second upload (200 stored duplicate) remounts the panel for IMPORT_2 and shows warnings only.
  await submitStatement(page, 'bang-ke-warn.csv', 'waybill,batch_ref\nWB002,B01\n');
  await expect(page.getByTestId('statement-duplicate')).toBeVisible();
  await expect(panel.getByTestId('validation-headline-warn')).toContainText(
    'Sẵn sàng đưa vào đối soát, có cảnh báo'
  );
  await expect(panel.getByTestId('validation-headline-warn')).toContainText(
    'Bảng kê chưa được đưa vào đối soát.'
  );
  await expect(panel.getByTestId('validation-reason')).toHaveCount(0);
  await expect(panel.getByTestId('validation-blocking-none')).toHaveText(
    'Vấn đề chặn: 0 vấn đề trên 0 dòng.'
  );
  await expect(panel.getByTestId('validation-warning')).toHaveCount(1);
  await expect(panel.getByTestId('validation-warning').first()).toContainText('charged_weight_g');
  expect(h.seenValidations).toHaveLength(2);
  expect(h.seenValidations[1].importId).toBe(IMPORT_2);
});

test('AC-IMP-02-09: STAGED clean statement shows ready; reload revealing unaccounted lines raises the no-silent-loss alert and blocks readiness', async ({
  page,
}) => {
  const clean = stagedReport({
    lines: {
      declared: 3,
      stored: 3,
      valid: 3,
      warning: 0,
      error: 0,
      blank_rows_skipped: 0,
      accounted: true,
    },
    non_blocking: { line_count: 0, issue_count: 0 },
    issues: [],
  });
  const unaccounted = stagedReport({
    promotable: false,
    blocking_reasons: ['LINES_UNACCOUNTED'],
    lines: {
      declared: 4,
      stored: 3,
      valid: 2,
      warning: 1,
      error: 0,
      blank_rows_skipped: 1,
      accounted: false,
    },
  });

  h.uploads = [uploadReply(201, 'STAGED')];
  h.validations = [validationOk(clean, 'corr-clean'), validationOk(unaccounted, 'corr-lost')];
  h.issuePages = [
    issuesOk(emptyIssuesPage(), 'corr-issues-clean'),
    issuesOk(stagedIssuesPage(), 'corr-issues-lost'),
  ];

  await openPage(page, h);
  await submitStatement(page);

  const panel = validationRegion(page);
  await expect(panel.getByTestId('validation-headline-ok')).toContainText(
    'Sẵn sàng đưa vào đối soát'
  );
  await expect(panel.getByTestId('validation-headline-ok')).toContainText(
    'Không có vấn đề chặn và mọi dòng đều có mặt. Bảng kê chưa được đưa vào đối soát.'
  );
  await expect(panel.getByTestId('validation-blocking-none')).toHaveText(
    'Vấn đề chặn: 0 vấn đề trên 0 dòng.'
  );
  await expect(panel.getByTestId('validation-warning-none')).toHaveText(
    'Cảnh báo (không chặn): 0 vấn đề trên 0 dòng.'
  );
  await expect(panel.getByTestId('validation-unaccounted')).toHaveCount(0);

  await panel.getByRole('button', { name: 'Tải lại' }).click();
  await expect.poll(() => h.seenValidations.length).toBe(2);

  await expect(panel.getByTestId('validation-headline-risk')).toContainText(
    'Không dùng được: bảng kê bị chặn'
  );
  await expect(panel.getByTestId('validation-headline-risk')).not.toContainText('Sẵn sàng');
  await expect(panel.getByTestId('validation-reason')).toHaveText([
    'Số dòng đã lưu không khớp số dòng ghi nhận lúc nhập: có dòng bị thiếu, không được dùng bảng kê này.',
  ]);
  await expect(panel.getByTestId('validation-unaccounted')).toHaveText(
    'Ghi nhận lúc nhập 4 dòng, hiện lưu 3 dòng; số dòng hoặc trạng thái không khớp với lúc nhập. Không dùng bảng kê này và báo cho bộ phận hỗ trợ.'
  );
  await expect(panel.getByTestId('validation-declared')).toHaveText('4');
  await expect(panel.getByTestId('validation-stored')).toHaveText('3');
});

test('AC-IMP-02-10/11: failed-load retry disables while in flight and recovers across 503, network drop, header-only 502, incoherent 200 and mismatched import_id', async ({
  page,
}) => {
  h.allowedStatuses.push(503, 502);
  h.allowedFailures.push('net::ERR_CONNECTION_RESET');

  let releaseRecovery!: () => void;
  const recoveryGate = new Promise<void>((done) => {
    releaseRecovery = done;
  });
  const recovered = validationOk(stagedReport(), 'corr-recovered');

  h.uploads = [uploadReply(201, 'STAGED')];
  h.validations = [
    errorReply(503, 'SERVICE_UNAVAILABLE', 'corr-val-503'),
    'drop',
    {
      status: 502,
      body: `<html>${SERVER_TEXT}</html>`,
      contentType: 'text/html',
      headers: { 'x-correlation-id': 'hdr-val-502' },
      offContract: true,
    },
    {
      status: 200,
      json: ok(blockedReport({ promotable: true }), 'corr-incoherent'),
      offContract: true,
    },
    validationOk(stagedReport({ import_id: IMPORT_2 }), 'corr-wrong-id'),
    async (route) => {
      await recoveryGate;
      expect(contractErrors(VALIDATION_OPERATION, recovered.status, recovered.json)).toEqual([]);
      await route.fulfill({
        status: recovered.status,
        contentType: 'application/json',
        body: JSON.stringify(recovered.json),
      });
    },
  ];
  h.issuePages = [issuesOk(stagedIssuesPage(), 'corr-issues-recovered')];

  await openPage(page, h);
  await submitStatement(page);

  const panel = validationRegion(page);
  const unknown = panel.getByTestId('validation-unknown');
  const reload = panel.getByRole('button', { name: 'Tải lại' });

  // 1. 503 -> reloadable unknown with body correlation id, no server text.
  await expect(unknown).toContainText('Chưa tải được kết quả kiểm tra');
  await expect(unknown).toContainText('Không có gì thay đổi.');
  await expect(unknown).toContainText('Mã tra cứu: corr-val-503');
  await expect(panel.getByTestId('validation-loaded')).toHaveCount(0);
  await expect(reload).toBeEnabled();

  // 2. Network drop -> unknown with client-generated UUID lookup code.
  await reload.click();
  await expect.poll(() => h.seenValidations.length).toBe(2);
  await expect(unknown).not.toContainText('corr-val-503');
  await expect(unknown.locator('code')).toHaveText(/^[0-9a-f-]{36}$/);

  // 3. Non-JSON 502 -> header correlation id fallback, HTML server text never shown.
  await reload.click();
  await expect(unknown).toContainText('Mã tra cứu: hdr-val-502');
  expect(h.seenValidations).toHaveLength(3);

  // 4. Incoherent 200 (BLOCKED claiming promotable: true) -> refused as unknown, never partial.
  await reload.click();
  await expect(unknown).toContainText('Mã tra cứu: corr-incoherent');
  await expect(panel.getByTestId('validation-loaded')).toHaveCount(0);
  expect(h.seenValidations).toHaveLength(4);

  // 5. Mismatched import_id -> refused as unknown.
  await reload.click();
  await expect(unknown).toContainText('Mã tra cứu: corr-wrong-id');
  await expect(panel.getByTestId('validation-loaded')).toHaveCount(0);
  expect(h.seenValidations).toHaveLength(5);

  // 6. Reload disables the button while in flight and recovers to the valid report.
  await reload.click();
  const loadingBtn = panel.getByRole('button', { name: 'Đang tải…' });
  await expect(loadingBtn).toBeDisabled();
  await expect.poll(() => h.seenValidations.length).toBe(6);
  await loadingBtn.click({ force: true });
  expect(h.seenValidations).toHaveLength(6);

  releaseRecovery();
  await expect(panel.getByTestId('validation-loaded')).toBeVisible();
  await expect(panel.getByTestId('validation-headline-warn')).toBeVisible();
  await expect(unknown).toHaveCount(0);
  await expect(reload).toBeEnabled();
});

test('AC-IMP-02-11: 403 forbidden and 404 not-found lock the validation panel without reload and without server text', async ({
  page,
}) => {
  h.allowedStatuses.push(403, 404);
  h.uploads = [
    uploadReply(201, 'STAGED', { id: IMPORT, file_name: 'bang-ke-403.csv' }),
    uploadReply(201, 'STAGED', { id: IMPORT_2, file_name: 'bang-ke-404.csv' }),
  ];
  h.validations = [
    errorReply(403, 'FORBIDDEN', 'corr-val-403'),
    errorReply(404, 'RESOURCE_NOT_FOUND', 'corr-val-404'),
  ];

  await openPage(page, h);
  await submitStatement(page, 'bang-ke-403.csv');

  const panel = validationRegion(page);
  const forbidden = panel.getByTestId('validation-forbidden');
  await expect(forbidden).toContainText('Không có quyền xem kết quả kiểm tra (403)');
  await expect(forbidden).toContainText('reconciliation:import_settlement_bank');
  await expect(forbidden).toContainText('Mã tra cứu: corr-val-403');
  await expect(panel.getByRole('button', { name: /Tải lại|Đang tải/ })).toHaveCount(0);
  await expect(panel.getByTestId('validation-loaded')).toHaveCount(0);

  await submitStatement(page, 'bang-ke-404.csv', 'waybill,batch_ref\nWB004,B01\n');
  const notFound = panel.getByTestId('validation-not-found');
  await expect(notFound).toContainText('Không tìm thấy bảng kê (404)');
  await expect(notFound).toContainText('thuộc tài khoản hãng ngoài phạm vi của bạn');
  await expect(notFound).toContainText('Mã tra cứu: corr-val-404');
  await expect(panel.getByRole('button', { name: /Tải lại|Đang tải/ })).toHaveCount(0);
  await expect(panel.getByTestId('validation-loaded')).toHaveCount(0);
  expect(h.seenValidations.map((v) => v.importId)).toEqual([IMPORT, IMPORT_2]);
});

test('AC-IMP-02-11: 401 for the stored session shows the sign-in link and clears stored auth on click', async ({
  page,
}) => {
  h.allowedStatuses.push(401);
  h.uploads = [uploadReply(201, 'STAGED')];
  h.validations = [errorReply(401, 'SESSION_INVALID', 'corr-val-401', { next_action: 'LOGIN' })];

  await openPage(page, h);
  await submitStatement(page);

  const panel = validationRegion(page);
  const notice = panel.getByTestId('validation-session');
  await expect(notice).toContainText('Phiên đăng nhập đã hết hạn');
  await expect(notice).toContainText('Mã tra cứu: corr-val-401');
  await expect(panel.getByRole('button', { name: /Tải lại|Đang tải/ })).toHaveCount(0);

  const signIn = notice.getByRole('link', { name: 'Đăng nhập lại' });
  await expect(signIn).toHaveAttribute('href', '/');
  await signIn.click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  const stored = await page.evaluate(() =>
    ['shipde_token', 'shipde_user', 'shipde_merchant'].map((k) => localStorage.getItem(k))
  );
  expect(stored).toEqual([null, null, null]);
});

test('AC-IMP-02-11/12: reload after another tab replaced the session sends nothing and keeps the newer sign-in', async ({
  page,
}) => {
  h.uploads = [uploadReply(201, 'STAGED')];
  h.validations = [validationOk(stagedReport(), 'corr-val-ok')];
  h.issuePages = [issuesOk(stagedIssuesPage(), 'corr-issues-ok')];

  await openPage(page, h);
  await submitStatement(page);

  const panel = validationRegion(page);
  await expect(panel.getByTestId('validation-loaded')).toBeVisible();
  await expect(panel.getByTestId('validation-issues-table')).toBeVisible();
  expect(h.seenValidations).toHaveLength(1);
  expect(h.seenIssuePages).toHaveLength(1);

  await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-tab-token'));
  await panel.getByRole('button', { name: 'Tải lại' }).click();

  const replaced = panel.getByTestId('validation-replaced');
  await expect(replaced).toContainText('Phiên đăng nhập đã được thay bằng một lần đăng nhập khác');
  await expect(replaced).toContainText('Tải lại trang');
  await expect(panel.getByRole('button', { name: /Tải lại|Đang tải/ })).toHaveCount(0);
  await expect(panel.getByRole('link', { name: 'Đăng nhập lại' })).toHaveCount(0);
  expect(h.seenValidations).toHaveLength(1);
  expect(h.seenIssuePages).toHaveLength(1);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-tab-token');
});

test('AC-IMP-02-11: an in-flight 401 after another tab replaced the session shows replaced and keeps the newer sign-in', async ({
  page,
}) => {
  h.allowedStatuses.push(401);
  // A replaced answer is decided at its status line and cancels its body stream.
  h.allowedFailures.push('net::ERR_ABORTED');

  let release401!: () => void;
  const gate = new Promise<void>((done) => {
    release401 = done;
  });
  const expired = errorReply(
    401,
    'SESSION_INVALID',
    'corr-body-401',
    { next_action: 'LOGIN' },
    { 'x-correlation-id': 'hdr-replaced-401' }
  );

  h.uploads = [uploadReply(201, 'STAGED')];
  h.validations = [
    async (route) => {
      await gate;
      expect(contractErrors(VALIDATION_OPERATION, expired.status, expired.json)).toEqual([]);
      await route.fulfill({
        status: expired.status,
        contentType: 'application/json',
        headers: expired.headers,
        body: JSON.stringify(expired.json),
      });
    },
  ];

  await openPage(page, h);
  await submitStatement(page);
  await expect.poll(() => h.seenValidations.length).toBe(1);

  await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-tab-token'));
  release401();

  const panel = validationRegion(page);
  const replaced = panel.getByTestId('validation-replaced');
  await expect(replaced).toContainText('Tải lại trang');
  await expect(replaced).toContainText('hdr-replaced-401');
  await expect(replaced).not.toContainText('corr-body-401');
  await expect(panel.getByTestId('validation-session')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-tab-token');
});

test('AC-IMP-02-13/16 (Slice B2): pages issue lines forward/back, filters by severity/field/code and B1 group shortcut, resets page on filter change, and keeps shipment/payer data out of URLs', async ({
  page,
}) => {
  const blockingOnly = {
    import_id: IMPORT,
    items: [
      {
        row_number: 4,
        status: 'ERROR',
        issues: [{ field: 'cod_vnd', code: 'INVALID_AMOUNT', severity: 'BLOCKING' }],
      },
    ],
    next_cursor: null,
  };
  const waybillWarning = {
    import_id: IMPORT,
    items: [
      {
        row_number: 9,
        status: 'WARNING',
        issues: [{ field: 'waybill', code: 'DUPLICATE_WAYBILL', severity: 'WARNING' }],
      },
    ],
    next_cursor: null,
  };

  h.uploads = [uploadReply(201, 'BLOCKED')];
  h.validations = [validationOk(blockedReport(), 'corr-val-b2')];
  h.issuePages = [
    issuesOk(blockedIssuesPage1(), 'corr-iss-p1'),
    issuesOk(blockedIssuesPage2(), 'corr-iss-p2'),
    issuesOk(blockedIssuesPage1(), 'corr-iss-p1-back'),
    issuesOk(blockedIssuesPage2(), 'corr-iss-p2-again'),
    issuesOk(blockingOnly, 'corr-iss-blocking'),
    issuesOk(emptyIssuesPage(), 'corr-iss-empty'),
    issuesOk(blockedIssuesPage1(), 'corr-iss-cleared'),
    issuesOk(waybillWarning, 'corr-iss-group'),
  ];

  await openPage(page, h);
  await submitStatement(page);

  const panel = validationRegion(page);
  const section = panel.getByTestId('validation-issues-section');
  await expect(section.getByTestId('validation-issues-table')).toBeVisible();
  await expect(section.getByTestId('validation-issue-line')).toHaveCount(2);
  await expect(section.getByTestId('validation-issues-page')).toHaveText('Trang 1 · Còn trang sau');
  await expect(section.getByTestId('validation-issues-prev')).toBeDisabled();
  await expect(section.getByTestId('validation-issues-next')).toBeEnabled();
  await expect(section.getByTestId('validation-issues-summary')).toContainText(
    'Trang 1 · 2 dòng (dòng 2–4; 1 dòng lỗi chặn, 1 dòng cảnh báo)'
  );

  // Page 1 -> Page 2 sends opaque cursor; Page 2 -> Page 1 drops cursor.
  await section.getByTestId('validation-issues-next').click();
  await expect(section.getByTestId('validation-issues-page')).toHaveText('Trang 2 · Trang cuối');
  await expect(section.getByTestId('validation-issue-line')).toHaveCount(1);
  await expect(section.getByTestId('validation-issue-line').first()).toContainText('9');
  await expect(section.getByTestId('validation-issue-line').first()).toContainText(
    'DUPLICATE_WAYBILL'
  );
  await expect(section.getByTestId('validation-issues-next')).toBeDisabled();
  await expect(section.getByTestId('validation-issues-prev')).toBeEnabled();
  expect(h.seenIssuePages[1].params).toEqual({ limit: '20', cursor: 'cur_page_2_row_4' });

  await section.getByTestId('validation-issues-prev').click();
  await expect(section.getByTestId('validation-issues-page')).toHaveText('Trang 1 · Còn trang sau');
  expect(h.seenIssuePages[2].params).toEqual({ limit: '20' });

  // Advance to Page 2, then change severity filter -> MUST reset to Page 1 and omit cursor!
  await section.getByTestId('validation-issues-next').click();
  await expect(section.getByTestId('validation-issues-page')).toHaveText('Trang 2 · Trang cuối');

  await section.getByTestId('validation-issues-filter-severity').selectOption('BLOCKING');
  await expect(section.getByTestId('validation-issues-page')).toHaveText('Trang 1 · Trang cuối');
  await expect(section.getByTestId('validation-issue-line')).toHaveCount(1);
  await expect(section.getByTestId('validation-issue-line').first()).toContainText('cod_vnd');
  expect(h.seenIssuePages[4].params).toEqual({ severity: 'BLOCKING', limit: '20' });

  // Combine with incompatible field -> empty filtered state with clear-filter CTA.
  await section.getByTestId('validation-issues-filter-field').selectOption('waybill');
  await expect(section.getByTestId('validation-issues-empty')).toBeVisible();
  await expect(section.getByTestId('validation-issues-active-filters')).toContainText(
    'Mức độ: Chặn · Cột: Mã vận đơn (waybill)'
  );
  expect(h.seenIssuePages[5].params).toEqual({
    severity: 'BLOCKING',
    field: 'waybill',
    limit: '20',
  });

  // Clear filters resets to unfiltered Page 1.
  await section.getByTestId('validation-issues-clear').click();
  await expect(section.getByTestId('validation-issue-line')).toHaveCount(2);
  expect(h.seenIssuePages[6].params).toEqual({ limit: '20' });

  // Clicking B1 group row shortcut filters all 3 params and resets to Page 1.
  await panel.getByTestId('validation-inspect-waybill-DUPLICATE_WAYBILL').click();
  await expect(section.getByTestId('validation-issue-line')).toHaveCount(1);
  await expect(section.getByTestId('validation-issues-filter-severity')).toHaveValue('WARNING');
  await expect(section.getByTestId('validation-issues-filter-field')).toHaveValue('waybill');
  await expect(section.getByTestId('validation-issues-filter-code')).toHaveValue(
    'DUPLICATE_WAYBILL'
  );
  expect(h.seenIssuePages[7].params).toEqual({
    severity: 'WARNING',
    field: 'waybill',
    code: 'DUPLICATE_WAYBILL',
    limit: '20',
  });

  // Browser URL stays clean and no request ever carries shipment/waybill/payer data.
  expect(page.url()).toBe(`${ORIGIN}/reconciliation/carrier-statements`);
  for (const seen of h.seenIssuePages) {
    expect(seen.auth).toBe(`Bearer ${TOKEN}`);
    expect(seen.postData).toBeNull();
    expect(seen.search).not.toMatch(/WB001|payer|shipment/i);
  }

  const axe = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();
  expect(axe.violations).toEqual([]);
});

test('AC-IMP-02-14/16 (Slice B2): cancels stale in-flight issue reads on filter change and import switch so older responses never overwrite newer generation', async ({
  page,
}) => {
  h.allowedFailures.push('net::ERR_ABORTED');

  let releaseSlowFilter!: () => void;
  const slowFilterGate = new Promise<void>((done) => {
    releaseSlowFilter = done;
  });
  let releaseOldImportIssues!: () => void;
  const oldImportGate = new Promise<void>((done) => {
    releaseOldImportIssues = done;
  });

  const warningSlow = issuesOk(
    {
      import_id: IMPORT,
      items: [
        {
          row_number: 9,
          status: 'WARNING',
          issues: [{ field: 'waybill', code: 'DUPLICATE_WAYBILL', severity: 'WARNING' }],
        },
      ],
      next_cursor: null,
    },
    'corr-slow-stale'
  );
  const blockingFast = issuesOk(
    {
      import_id: IMPORT,
      items: [
        {
          row_number: 4,
          status: 'ERROR',
          issues: [{ field: 'cod_vnd', code: 'INVALID_AMOUNT', severity: 'BLOCKING' }],
        },
      ],
      next_cursor: null,
    },
    'corr-fast-fresh'
  );
  const import2Issues = issuesOk(stagedIssuesPage({ import_id: IMPORT_2 }), 'corr-import-2-issues');

  h.uploads = [
    uploadReply(201, 'BLOCKED', { id: IMPORT, file_name: 'bang-ke-1.csv' }),
    uploadReply(201, 'STAGED', { id: IMPORT_2, revision: 3, file_name: 'bang-ke-2.csv' }),
  ];
  h.validations = [
    validationOk(blockedReport(), 'corr-val-1'),
    validationOk(stagedReport({ import_id: IMPORT_2 }), 'corr-val-2'),
  ];
  h.issuePages = [
    issuesOk(blockedIssuesPage1(), 'corr-init'),
    async (route) => {
      await slowFilterGate;
      await route.fulfill({
        status: warningSlow.status,
        contentType: 'application/json',
        body: JSON.stringify(warningSlow.json),
      });
    },
    blockingFast,
    async (route) => {
      await oldImportGate;
      await route.fulfill({
        status: blockingFast.status,
        contentType: 'application/json',
        body: JSON.stringify(blockingFast.json),
      });
    },
    import2Issues,
  ];

  await openPage(page, h);
  await submitStatement(page, 'bang-ke-1.csv');

  const panel = validationRegion(page);
  const section = panel.getByTestId('validation-issues-section');
  await expect(section.getByTestId('validation-issues-table')).toBeVisible();

  // Trigger slow filter WARNING, then switch immediately to BLOCKING while WARNING is in flight.
  await section.getByTestId('validation-issues-filter-severity').selectOption('WARNING');
  await expect(section.getByTestId('validation-issues-loading')).toBeVisible();
  await expect.poll(() => h.seenIssuePages.length).toBe(2);

  await section.getByTestId('validation-issues-filter-severity').selectOption('BLOCKING');
  await expect(section.getByTestId('validation-issues-table')).toBeVisible();
  await expect(section.getByTestId('validation-issue-line')).toHaveCount(1);
  await expect(section.getByTestId('validation-issue-line').first()).toContainText('cod_vnd');

  // Releasing the stale WARNING response afterwards must never overwrite the fresh BLOCKING page.
  releaseSlowFilter();
  await page.waitForTimeout(100);
  await expect(section.getByTestId('validation-issue-line').first()).toContainText('cod_vnd');
  await expect(section.getByTestId('validation-issue-line').first()).not.toContainText(
    'DUPLICATE_WAYBILL'
  );

  // Trigger another slow read on IMPORT, then upload IMPORT_2 before it finishes.
  await section.getByTestId('validation-issues-filter-code').selectOption('INVALID_AMOUNT');
  await expect.poll(() => h.seenIssuePages.length).toBe(4);

  await submitStatement(page, 'bang-ke-2.csv', 'waybill,batch_ref\nWB002,B01\n');
  await expect(panel.getByTestId('validation-headline-warn')).toBeVisible();
  await expect(section.getByTestId('validation-issue-line')).toHaveCount(1);
  await expect(section.getByTestId('validation-issue-line').first()).toContainText(
    'charged_weight_g'
  );

  releaseOldImportIssues();
  await page.waitForTimeout(100);
  await expect(section.getByTestId('validation-issue-line').first()).toContainText(
    'charged_weight_g'
  );
  expect(h.seenIssuePages.at(-1)?.importId).toBe(IMPORT_2);
});

test('AC-IMP-02-15 (Slice B2): handles 503 retry, off-contract 200 refusal, 400 stale cursor restart, and 403/404 locks while preserving B1 report', async ({
  page,
}) => {
  h.allowedStatuses.push(503, 400, 403, 404);

  h.uploads = [
    uploadReply(201, 'BLOCKED', { id: IMPORT, file_name: 'bang-ke-err.csv' }),
    uploadReply(201, 'STAGED', { id: IMPORT_2, revision: 3, file_name: 'bang-ke-404.csv' }),
  ];
  h.validations = [
    validationOk(blockedReport(), 'corr-val-kept'),
    validationOk(stagedReport({ import_id: IMPORT_2 }), 'corr-val-kept-2'),
  ];
  h.issuePages = [
    errorReply(503, 'SERVICE_UNAVAILABLE', 'corr-iss-503'),
    {
      status: 200,
      json: ok(
        blockedIssuesPage1({
          items: [
            {
              row_number: 2,
              status: 'WARNING',
              waybill: 'WB-LEAK',
              issues: [{ field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' }],
            },
          ],
        }),
        'corr-iss-leaked'
      ),
      offContract: true,
    },
    issuesOk(blockedIssuesPage1(), 'corr-iss-p1-ok'),
    errorReply(400, 'VALIDATION_ERROR', 'corr-iss-cursor', {
      fields: [{ field: 'cursor', code: 'INVALID_CURSOR' }],
    }),
    issuesOk(blockedIssuesPage1(), 'corr-iss-restarted'),
    errorReply(403, 'FORBIDDEN', 'corr-iss-403'),
    errorReply(404, 'RESOURCE_NOT_FOUND', 'corr-iss-404'),
  ];

  await openPage(page, h);
  await submitStatement(page, 'bang-ke-err.csv');

  const panel = validationRegion(page);
  const section = panel.getByTestId('validation-issues-section');

  // B1 report remains visible and intact while B2 handles 503.
  await expect(panel.getByTestId('validation-headline-risk')).toBeVisible();
  const unknown = section.getByTestId('validation-issues-unknown');
  await expect(unknown).toContainText('Chưa tải được danh sách dòng có vấn đề');
  await expect(unknown).toContainText('Mã tra cứu: corr-iss-503');

  // Retry hits off-contract 200 with leaked waybill -> refused as unknown, never renders leaked value.
  await section.getByTestId('validation-issues-retry').click();
  await expect(unknown).toContainText('Mã tra cứu: corr-iss-leaked');
  await expect(section.getByText('WB-LEAK')).toHaveCount(0);

  // Retry recovers Page 1.
  await section.getByTestId('validation-issues-retry').click();
  await expect(section.getByTestId('validation-issues-table')).toBeVisible();

  // Next page gets 400 cursor:INVALID_CURSOR -> stale-cursor notice + restart from Page 1.
  await section.getByTestId('validation-issues-next').click();
  const stale = section.getByTestId('validation-issues-stale-cursor');
  await expect(stale).toContainText('Con trỏ trang không còn khớp bộ lọc hoặc dữ liệu hiện tại');
  await expect(stale).toContainText('Mã tra cứu: corr-iss-cursor');
  await section.getByTestId('validation-issues-restart').click();
  await expect(section.getByTestId('validation-issues-table')).toBeVisible();
  await expect(section.getByTestId('validation-issues-page')).toHaveText('Trang 1 · Còn trang sau');

  // Filter change hits 403 -> locks issue-lines section & disables filters while B1 report stays visible.
  await section.getByTestId('validation-issues-filter-severity').selectOption('BLOCKING');
  const forbidden = section.getByTestId('validation-issues-forbidden');
  await expect(forbidden).toContainText('reconciliation:import_settlement_bank');
  await expect(forbidden).toContainText('Mã tra cứu: corr-iss-403');
  await expect(section.getByTestId('validation-issues-retry')).toHaveCount(0);
  await expect(section.getByTestId('validation-issues-filter-severity')).toBeDisabled();
  await expect(panel.getByTestId('validation-headline-risk')).toBeVisible();

  // Second upload hits 404 on /validation/issues -> locks section without retry, preserves B1 STAGED report.
  await submitStatement(page, 'bang-ke-404.csv', 'waybill,batch_ref\nWB004,B01\n');
  await expect(panel.getByTestId('validation-headline-warn')).toBeVisible();
  const notFound = section.getByTestId('validation-issues-not-found');
  await expect(notFound).toContainText('Không tìm thấy bảng kê để đọc dòng vấn đề (404)');
  await expect(notFound).toContainText('Mã tra cứu: corr-iss-404');
  await expect(section.getByTestId('validation-issues-retry')).toHaveCount(0);
});

test('AC-IMP-02-15/16 (Slice B2): replaced session cancels in-flight reads on storage event, sends nothing on filter/page change, and 401 clears stored auth on sign-in click', async ({
  page,
}) => {
  h.allowedStatuses.push(401);
  h.allowedFailures.push('net::ERR_ABORTED');

  let releaseInFlight!: () => void;
  const inFlightGate = new Promise<void>((done) => {
    releaseInFlight = done;
  });

  h.uploads = [
    uploadReply(201, 'BLOCKED', { id: IMPORT, file_name: 'bang-ke-s1.csv' }),
    uploadReply(201, 'STAGED', { id: IMPORT_2, revision: 3, file_name: 'bang-ke-s2.csv' }),
  ];
  h.validations = [
    validationOk(blockedReport(), 'corr-val-s1'),
    validationOk(stagedReport({ import_id: IMPORT_2 }), 'corr-val-s2'),
  ];
  h.issuePages = [
    issuesOk(blockedIssuesPage1(), 'corr-iss-s1'),
    async (route) => {
      await inFlightGate;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(ok(blockedIssuesPage2(), 'corr-iss-stale-tab')),
      });
    },
    errorReply(401, 'SESSION_INVALID', 'corr-iss-401', { next_action: 'LOGIN' }),
  ];

  await openPage(page, h);
  await submitStatement(page, 'bang-ke-s1.csv');

  const panel = validationRegion(page);
  const section = panel.getByTestId('validation-issues-section');
  await expect(section.getByTestId('validation-issues-table')).toBeVisible();
  expect(h.seenIssuePages).toHaveLength(1);

  // Start Page 2 read, then simulate another tab switching session via StorageEvent.
  await section.getByTestId('validation-issues-next').click();
  await expect.poll(() => h.seenIssuePages.length).toBe(2);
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

  // In-flight read is cancelled immediately and stale rows are replaced by the reload notice.
  await expect(section.getByTestId('validation-issues-replaced')).toContainText('Tải lại trang');
  await expect(section.getByTestId('validation-issues-table')).toHaveCount(0);
  releaseInFlight();
  await page.waitForTimeout(80);
  await expect(section.getByTestId('validation-issues-table')).toHaveCount(0);
  expect(h.seenIssuePages).toHaveLength(2);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-tab-token');

  // Restore original token to exercise 401 SESSION_INVALID on issue lines.
  await page.evaluate((tok) => localStorage.setItem('shipde_token', tok), TOKEN);
  await submitStatement(page, 'bang-ke-s2.csv', 'waybill,batch_ref\nWB005,B01\n');
  const expired = section.getByTestId('validation-issues-session');
  await expect(expired).toContainText('Phiên đăng nhập đã hết hạn');
  await expect(expired).toContainText('Mã tra cứu: corr-iss-401');
  const signIn = expired.getByRole('link', { name: 'Đăng nhập lại' });
  await signIn.click();
  await expect(page).toHaveURL(`${ORIGIN}/`);
  const stored = await page.evaluate(() =>
    ['shipde_token', 'shipde_user', 'shipde_merchant'].map((k) => localStorage.getItem(k))
  );
  expect(stored).toEqual([null, null, null]);
});
