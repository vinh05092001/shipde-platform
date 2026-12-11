import { expect, test, type Page, type Route } from '@playwright/test';
import { ACCOUNT } from '../src/tests/carrier-statement-validation-fixture';
import { contractErrors } from './openapi-response';
import {
  ORIGIN,
  UPLOAD_PATH,
  PERIODS_PATH,
  TOKEN,
  SERVER_TEXT,
  GET_IMPORT_RE,
  VALIDATION_RE,
  VALIDATION_ISSUES_RE,
  PROMOTION_RE,
  type Answer,
  type Harness,
} from './carrier-statement-promotion-fixtures';
import { ensureBundle } from './carrier-statement-promotion-bundle';

export async function fulfillAnswer(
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

export async function openPage(page: Page, h: Harness): Promise<void> {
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

export const uploadRegion = (page: Page) =>
  page.getByRole('region', { name: 'Tải lên bảng kê hãng (CSV mẫu v1)' });
export const historyRegion = (page: Page) => page.getByRole('region', { name: 'Lịch sử bảng kê' });

export async function submitUpload(page: Page, fileName = 'bang-ke.csv'): Promise<void> {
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

export let h: Harness;

export function registerStatementHarness() {
  test.beforeAll(async () => {
    await ensureBundle();
  });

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
}
