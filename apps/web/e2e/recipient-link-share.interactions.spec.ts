import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import { contractErrors } from './openapi-response';
import { ok, ORIGIN, PATH, SECRET, SHIPMENT, tracking } from './shipment-tracking-harness';

const SHIPMENT_B = '00000000-0000-4000-8000-000000000009';
const ISSUE_PATH = `/api/v1/shipments/${SHIPMENT}/recipient-links`;
const LINK_ID = '00000000-0000-4000-8000-0000000000cc';
const VALID_TOKEN = 'AbCdEfGh' + 'IjKlMnOp' + 'QrStUvWx' + 'Yz012345' + '6789_-Ab' + 'CdE';
const INVALID_TOKEN = 'SHORT_BAD_RAW_TOKEN_42_CHARS_DO_NOT_LEAK_1';

const issued201 = (token = VALID_TOKEN, extra: object = {}, correlation = 'corr-201') => ({
  status: 201,
  headers: { 'Cache-Control': 'private, no-store', 'x-correlation-id': correlation },
  json: {
    data: {
      link_id: LINK_ID,
      shipment_id: SHIPMENT,
      token,
      expires_at: '2026-12-19T03:00:00Z',
      ...extra,
    },
    meta: { correlation_id: correlation },
  },
});

const failureReply = (status: number) => ({
  status,
  headers: { 'Cache-Control': 'private, no-store', 'x-correlation-id': `corr-${status}` },
  contentType: 'application/json',
  body: `{"error":{"code":"ERR","message":"${SECRET}"`,
});

let bundleCode: string;
const issues = new WeakMap<
  Page,
  { list: string[]; allowed: number[]; aborts: boolean; logs: string[] }
>();

const allowStatus = (page: Page, ...statuses: number[]) => {
  issues.get(page)!.allowed.push(...statuses);
};
const allowAborts = (page: Page) => {
  issues.get(page)!.aborts = true;
};

function buildHarnessBundle(): string {
  const webRoot = resolve(process.cwd());
  const cacheDir = resolve(webRoot, 'node_modules', '.cache');
  mkdirSync(cacheDir, { recursive: true });
  const entry = resolve(cacheDir, `recipient-link-share-${process.pid}-${Date.now()}.tsx`);
  writeFileSync(
    entry,
    `import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ShipmentTrackingScreen } from '../../src/features/tracking/ShipmentTrackingScreen';
import { AuthProvider, useAuth } from '../../src/context/AuthContext';
function Shell({ children }: { children: React.ReactNode }) {
  const { token } = useAuth();
  return token ? <div data-testid="shell-wrapped">{children}</div> : <>{children}</>;
}
function Host() {
  const [shipmentId, setShipmentId] = useState('${SHIPMENT}');
  (window as unknown as { switchShipment: (id: string) => void }).switchShipment = setShipmentId;
  return <ShipmentTrackingScreen shipmentId={shipmentId} />;
}
(window as unknown as { mountShareHost: () => void }).mountShareHost = () =>
  createRoot(document.getElementById('root')!).render(
    <AuthProvider><Shell><Host /></Shell></AuthProvider>
  );
`,
    'utf8'
  );
  try {
    return execFileSync(
      'bun',
      [
        'build',
        entry,
        '--target=browser',
        '--define',
        'process.env={}',
        '--define',
        'process.env.NODE_ENV="test"',
        '--define',
        `process.env.NEXT_PUBLIC_API_URL=${JSON.stringify(ORIGIN)}`,
      ],
      { cwd: webRoot, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 }
    );
  } finally {
    rmSync(entry, { force: true });
  }
}

test.beforeAll(() => {
  expect(contractErrors('createRecipientTrackingLink', 201, issued201().json)).toEqual([]);
  bundleCode = buildHarnessBundle();
});

test.beforeEach(async ({ page }) => {
  const state = {
    list: [] as string[],
    allowed: [] as number[],
    aborts: false,
    logs: [] as string[],
  };
  issues.set(page, state);
  page.on('pageerror', (e) => state.list.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    state.logs.push(m.text());
    if (m.type() === 'error' && !m.text().startsWith('Failed to load resource')) {
      state.list.push(`console: ${m.text()}`);
    }
  });
  page.on('request', (r) => {
    if (new URL(r.url()).origin !== ORIGIN) state.list.push(`foreign: ${r.url()}`);
  });
  page.on('requestfailed', (r) => {
    if (!(state.aborts && r.failure()?.errorText === 'net::ERR_ABORTED')) {
      state.list.push(`failed: ${r.url()}`);
    }
  });
  page.on('response', (r) => {
    if (r.status() >= 400 && !state.allowed.includes(r.status())) {
      state.list.push(`HTTP ${r.status()}: ${r.url()}`);
    }
  });
  await page.route(`${ORIGIN}/`, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><html lang="vi"><head><title>Hành trình vận đơn</title></head><body><div id="root"></div></body></html>',
    })
  );
  await page.goto(`${ORIGIN}/`);
  await page.evaluate(() => {
    localStorage.setItem('shipde_user', JSON.stringify({ id: 'u1', full_name: 'Vận hành' }));
    localStorage.setItem('shipde_merchant', JSON.stringify({ id: 'm1', name: 'Shop' }));
    localStorage.setItem('shipde_token', 'session-token');
  });
});

test.afterEach(async ({ page }) => {
  const state = issues.get(page)!;
  expect(state.list).toEqual([]);
  for (const log of state.logs) {
    expect(log).not.toContain(VALID_TOKEN);
    expect(log).not.toContain(INVALID_TOKEN);
  }
});

async function mountScreen(
  page: Page,
  options: {
    trackingReply?: () => Parameters<Route['fulfill']>[0];
    onIssue?: (
      n: number,
      route: Route
    ) =>
      | Promise<Parameters<Route['fulfill']>[0] | undefined>
      | Parameters<Route['fulfill']>[0]
      | undefined;
  } = {}
) {
  const posts: {
    count: number;
    bodies: (string | null)[];
    headers: Record<string, string>[];
  } = { count: 0, bodies: [], headers: [] };

  await page.route(`${ORIGIN}${PATH}`, async (route) => {
    const reply = options.trackingReply ? options.trackingReply() : ok(tracking());
    await route.fulfill(reply);
  });
  await page.route(`${ORIGIN}/api/v1/shipments/${SHIPMENT_B}/tracking`, async (route) => {
    await route.fulfill(
      ok(tracking({ shipment_id: SHIPMENT_B, tracking_code: 'GHTK999999', carrier_code: 'GHTK' }))
    );
  });
  await page.route(`${ORIGIN}${ISSUE_PATH}`, async (route) => {
    posts.count += 1;
    expect(route.request().method()).toBe('POST');
    posts.bodies.push(route.request().postData());
    posts.headers.push(route.request().headers());
    const reply = options.onIssue ? await options.onIssue(posts.count, route) : issued201();
    if (reply) await route.fulfill(reply).catch(() => {});
  });

  await page.addScriptTag({ content: bundleCode });
  await page.evaluate(() => (window as unknown as { mountShareHost: () => void }).mountShareHost());
  return posts;
}

test('requires deliberate confirmation, sends bodyless single-flight POST, copies same-origin URL from memory without storage', async ({
  page,
}) => {
  let releaseIssue: () => void = () => {};
  const heldIssue = new Promise<void>((done) => (releaseIssue = done));
  const copiedValues: string[] = [];
  await page.exposeFunction('recordCopied', (value: string) => copiedValues.push(value));
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          await (window as unknown as { recordCopied: (t: string) => Promise<void> }).recordCopied(
            text
          );
        },
      },
    });
  });

  const posts = await mountScreen(page, {
    onIssue: async () => {
      await heldIssue;
      return issued201();
    },
  });

  await expect(page.getByTestId('tracking-code')).toHaveText('GHNLM8X2K9');
  expect(posts.count).toBe(0);

  // Opening and canceling sends zero POSTs.
  const trigger = page.getByTestId('share-recipient-link-trigger');
  await trigger.click();
  await expect(page.getByTestId('share-recipient-link-sheet')).toBeVisible();
  await expect(page.getByTestId('share-recipient-link-earlier-note')).toContainText(
    'các liên kết đã tạo trước đó vẫn tiếp tục có hiệu lực cho đến khi hết hạn'
  );
  expect(posts.count).toBe(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByTestId('share-recipient-link-cancel').click();
  await expect(page.getByTestId('share-recipient-link-sheet')).toHaveCount(0);
  expect(posts.count).toBe(0);

  // Re-open and confirm: single in-flight POST with no body, no Content-Type, no Referer.
  await trigger.click();
  const confirm = page.getByTestId('share-recipient-link-confirm');
  await confirm.click();
  await expect(confirm).toBeDisabled();
  await expect(confirm).toHaveText('Đang tạo liên kết…');
  await confirm.click({ force: true });
  expect(posts.count).toBe(1);
  expect(posts.bodies[0]).toBeNull();
  expect(posts.headers[0].authorization).toBe('Bearer session-token');
  expect(posts.headers[0]['content-type']).toBeUndefined();
  expect(posts.headers[0].referer).toBeUndefined();

  releaseIssue();
  const expectedUrl = `${ORIGIN}/recipient-tracking/${VALID_TOKEN}`;
  const urlInput = page.getByTestId('share-recipient-link-url');
  await expect(urlInput).toHaveValue(expectedUrl);
  await expect(page.getByTestId('share-recipient-link-id')).toHaveText(LINK_ID);
  await expect(page.getByText('corr-201')).toBeVisible();
  await expect(page.getByTestId('share-recipient-link-sheet')).toContainText('10:00 19/12/2026');
  await expect(page.getByTestId('share-recipient-link-sheet')).toContainText(
    'Các liên kết đã tạo trước đó vẫn tiếp tục có hiệu lực cho đến khi hết hạn.'
  );
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.getByTestId('share-recipient-link-copy').click();
  await expect(page.getByTestId('share-recipient-link-copy-status')).toContainText(
    'Đã sao chép liên kết vào bộ nhớ tạm.'
  );
  expect(copiedValues).toEqual([expectedUrl]);

  // Neither localStorage nor sessionStorage holds the issued token or URL.
  const storageDump = await page.evaluate(() => ({
    local: JSON.stringify(localStorage),
    session: JSON.stringify(sessionStorage),
  }));
  expect(storageDump.local).not.toContain(VALID_TOKEN);
  expect(storageDump.local).not.toContain(LINK_ID);
  expect(storageDump.session).not.toContain(VALID_TOKEN);

  // Closing clears the in-memory token; re-opening starts fresh at confirmation.
  await page.getByTestId('share-recipient-link-close').click();
  await expect(page.getByTestId('share-recipient-link-sheet')).toHaveCount(0);
  await trigger.click();
  await expect(page.getByTestId('share-recipient-link-url')).toHaveCount(0);
  await expect(page.getByTestId('share-recipient-link-confirm')).toBeVisible();
});

test('falls back to accessible manual selection when clipboard is unavailable or denied', async ({
  page,
}) => {
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async () => {
          throw new DOMException('Clipboard blocked', 'NotAllowedError');
        },
      },
    });
  });

  await mountScreen(page);
  await page.getByTestId('share-recipient-link-trigger').click();
  await page.getByTestId('share-recipient-link-confirm').click();

  const expectedUrl = `${ORIGIN}/recipient-tracking/${VALID_TOKEN}`;
  const urlInput = page.getByTestId('share-recipient-link-url');
  await expect(urlInput).toHaveValue(expectedUrl);

  await page.getByTestId('share-recipient-link-copy').click();
  await expect(page.getByTestId('share-recipient-link-copy-status')).toHaveCount(0);
  await expect(page.getByTestId('share-recipient-link-copy-manual')).toContainText(
    'sao chép thủ công'
  );

  const selection = await page.evaluate(() => {
    const el = document.querySelector<HTMLInputElement>('[data-testid="share-recipient-link-url"]');
    return {
      active: document.activeElement === el,
      start: el?.selectionStart,
      end: el?.selectionEnd,
    };
  });
  expect(selection.active).toBe(true);
  expect(selection.start).toBe(0);
  expect(selection.end).toBe(expectedUrl.length);

  await page.getByTestId('share-recipient-link-select').click();
  const reselected = await page.evaluate(() => {
    const el = document.querySelector<HTMLInputElement>('[data-testid="share-recipient-link-url"]');
    return document.activeElement === el && el?.selectionEnd === el?.value.length;
  });
  expect(reselected).toBe(true);
});

test('drops stale responses across sheet dismissal, shipment switch, and cross-tab session change', async ({
  page,
}) => {
  allowAborts(page);
  let releaseFirst: () => void = () => {};
  const holdFirst = new Promise<void>((done) => (releaseFirst = done));
  let releaseSecond: () => void = () => {};
  const holdSecond = new Promise<void>((done) => (releaseSecond = done));
  let releaseThird: () => void = () => {};
  const holdThird = new Promise<void>((done) => (releaseThird = done));

  await mountScreen(page, {
    onIssue: async (n) => {
      if (n === 1) await holdFirst;
      if (n === 2) await holdSecond;
      if (n === 3) await holdThird;
      return issued201();
    },
  });

  // 1) Dismiss sheet while POST is in flight -> late 201 is dropped.
  await page.getByTestId('share-recipient-link-trigger').click();
  await page.getByTestId('share-recipient-link-confirm').click();
  await expect(page.getByTestId('share-recipient-link-issuing')).toBeVisible();
  await page.getByTestId('share-recipient-link-cancel').click();
  releaseFirst();
  await page.waitForTimeout(50);
  await page.getByTestId('share-recipient-link-trigger').click();
  await expect(page.getByTestId('share-recipient-link-url')).toHaveCount(0);
  await expect(page.getByTestId('share-recipient-link-confirm')).toBeVisible();

  // 2) Cross-tab session change while POST is in flight -> drops token & lookup code, keeps newer token.
  await page.getByTestId('share-recipient-link-confirm').click();
  await expect(page.getByTestId('share-recipient-link-issuing')).toBeVisible();
  await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-tab-token'));
  releaseSecond();
  const changed = page.getByTestId('share-recipient-link-session_changed');
  await expect(changed).toContainText('Phiên đăng nhập đã thay đổi ở tab khác');
  await expect(changed).not.toContainText('corr-201');
  await expect(page.getByTestId('share-recipient-link-url')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-tab-token');

  // 3) Shipment switch while POST is in flight -> Shipment B never shows Shipment A's link.
  await page.evaluate(() => localStorage.setItem('shipde_token', 'session-token'));
  await page.getByTestId('share-recipient-link-close').click();
  await page.getByTestId('share-recipient-link-trigger').click();
  await page.getByTestId('share-recipient-link-confirm').click();
  await expect(page.getByTestId('share-recipient-link-issuing')).toBeVisible();
  await page.evaluate((nextId) => {
    (window as unknown as { switchShipment: (id: string) => void }).switchShipment(nextId);
  }, SHIPMENT_B);
  releaseThird();
  await expect(page.getByTestId('tracking-code')).toHaveText('GHTK999999');
  await expect(page.getByTestId('share-recipient-link-sheet')).toHaveCount(0);
  await expect(page.getByTestId('share-recipient-link-url')).toHaveCount(0);
});

test('wipes an already-issued link from memory if another tab changes session before copy', async ({
  page,
}) => {
  const copied: string[] = [];
  await page.exposeFunction('recordCopyAfterChange', (value: string) => copied.push(value));
  await page.evaluate(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          await (
            window as unknown as { recordCopyAfterChange: (t: string) => Promise<void> }
          ).recordCopyAfterChange(text);
        },
      },
    });
  });

  await mountScreen(page);
  await page.getByTestId('share-recipient-link-trigger').click();
  await page.getByTestId('share-recipient-link-confirm').click();
  await expect(page.getByTestId('share-recipient-link-url')).toHaveValue(
    `${ORIGIN}/recipient-tracking/${VALID_TOKEN}`
  );

  await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-tab-token'));
  await page.getByTestId('share-recipient-link-copy').click();
  await expect(page.getByTestId('share-recipient-link-session_changed')).toBeVisible();
  await expect(page.getByTestId('share-recipient-link-url')).toHaveCount(0);
  expect(copied).toEqual([]);
});

test('handles 401 session invalidation cleanly without leaking secrets', async ({ page }) => {
  allowStatus(page, 401);
  allowAborts(page);
  await mountScreen(page, { onIssue: () => failureReply(401) });

  await page.getByTestId('share-recipient-link-trigger').click();
  await page.getByTestId('share-recipient-link-confirm').click();

  const panel = page.getByTestId('tracking-session');
  await expect(panel).toContainText('Phiên đăng nhập không còn hiệu lực');
  await expect(panel).toContainText('corr-401');
  await expect(page.getByText(SECRET)).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
});

test('a stale 401 after another tab changed session neither signs out nor shows a lookup code', async ({
  page,
}) => {
  allowStatus(page, 401);
  allowAborts(page);
  let release401: () => void = () => {};
  const hold401 = new Promise<void>((done) => (release401 = done));
  await mountScreen(page, {
    onIssue: async () => {
      await hold401;
      return failureReply(401);
    },
  });

  await page.getByTestId('share-recipient-link-trigger').click();
  await page.getByTestId('share-recipient-link-confirm').click();
  await expect(page.getByTestId('share-recipient-link-issuing')).toBeVisible();
  await page.evaluate(() => localStorage.setItem('shipde_token', 'newer-tab-token'));
  release401();

  const changed = page.getByTestId('share-recipient-link-session_changed');
  await expect(changed).toContainText('Phiên đăng nhập đã thay đổi ở tab khác');
  await expect(changed).not.toContainText('corr-401');
  await expect(page.getByTestId('tracking-session')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe('newer-tab-token');
});

for (const [status, testId, expectedTitle] of [
  [403, 'share-recipient-link-forbidden', 'Bạn không có quyền tạo liên kết theo dõi (403)'],
  [404, 'share-recipient-link-not_found', 'Không tìm thấy vận đơn trong phạm vi được phép'],
  [503, 'share-recipient-link-unavailable', 'Chưa thể xác nhận việc tạo liên kết theo dõi'],
] as const) {
  test(`shows dedicated non-retrying ${status} state without leaking server details`, async ({
    page,
  }) => {
    allowStatus(page, status);
    allowAborts(page);
    const posts = await mountScreen(page, { onIssue: () => failureReply(status) });

    await page.getByTestId('share-recipient-link-trigger').click();
    await page.getByTestId('share-recipient-link-confirm').click();

    const alert = page.getByTestId(testId);
    await expect(alert).toContainText(expectedTitle);
    await expect(alert).toContainText(`corr-${status}`);
    await expect(page.getByText(SECRET)).toHaveCount(0);
    // Never offers a blind retry button for uncertain writes or locked 403/404 states.
    await expect(page.getByRole('button', { name: /Thử lại/i })).toHaveCount(0);
    expect(posts.count).toBe(1);
    expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
  });
}

test('rejects off-contract 201 with invalid 42-char token and does not auto-retry or echo token', async ({
  page,
}) => {
  const posts = await mountScreen(page, {
    onIssue: () => issued201(INVALID_TOKEN, {}, 'corr-bad-201'),
  });

  await page.getByTestId('share-recipient-link-trigger').click();
  await page.getByTestId('share-recipient-link-confirm').click();

  const alert = page.getByTestId('share-recipient-link-unavailable');
  await expect(alert).toContainText('Chưa thể xác nhận việc tạo liên kết theo dõi');
  await expect(alert).toContainText('corr-bad-201');
  await expect(page.getByText(INVALID_TOKEN)).toHaveCount(0);
  await expect(page.getByTestId('share-recipient-link-url')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Thử lại/i })).toHaveCount(0);
  expect(posts.count).toBe(1);
});

test('does not render share trigger when shipment tracking read is unauthorized (403)', async ({
  page,
}) => {
  allowStatus(page, 403);
  allowAborts(page);
  await mountScreen(page, { trackingReply: () => failureReply(403) });

  await expect(page.getByTestId('tracking-forbidden')).toBeVisible();
  await expect(page.getByTestId('share-recipient-link-trigger')).toHaveCount(0);
});
