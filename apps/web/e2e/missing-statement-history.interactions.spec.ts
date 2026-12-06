import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';
import type { MissingStatementHistoryEntry } from '@shipde/contracts';
import {
  buildBundle,
  failure,
  listed,
  openPage,
  row,
  SERVER_TEXT,
  TOKEN,
  type Harness,
} from './missing-statements-harness';
import { contractErrors } from './openapi-response';

const first = row(1);
const second = row(2);
const heading = 'Lịch sử đánh giá vận đơn';
const NEWER_TOKEN = `e30.${Buffer.from(JSON.stringify({ exp: 4102448400, tab: 2 })).toString('base64')}.y`;

function entry(
  sequence: number,
  outcome: MissingStatementHistoryEntry['outcome'] = 'STATEMENT_RECEIVED',
  over: Partial<MissingStatementHistoryEntry> = {}
): MissingStatementHistoryEntry {
  const received = outcome === 'STATEMENT_RECEIVED';
  const incomplete = outcome === 'DATA_INCOMPLETE';
  const hasMilestones = !received && !incomplete && outcome !== 'SHIPMENT_NOT_DELIVERED';
  return {
    sequence,
    evaluated_at: '2026-11-12T08:05:00.000Z',
    outcome,
    reason_code: incomplete ? 'NO_SETTLEMENT_POLICY' : null,
    policy_version_id: incomplete ? null : 'policy-2026-11',
    milestone_a: hasMilestones ? '2026-11-03T03:00:00.000Z' : null,
    milestone_b: hasMilestones ? '2026-11-06T10:00:00.000Z' : null,
    milestone_c: hasMilestones ? '2026-11-11T17:00:00.000Z' : null,
    delivered_at: '2026-11-01T03:00:00.000Z',
    has_statement_line: received,
    valid_exclusion: false,
    causes: sequence === 1 ? ['INITIAL'] : ['DATA'],
    ...over,
  };
}

async function history(
  route: Route,
  shipmentId: string,
  items: MissingStatementHistoryEntry[],
  next: number | null = null
) {
  const json = {
    data: { shipment_id: shipmentId, items, next_before_sequence: next },
    meta: { correlation_id: 'corr-history' },
  };
  expect(contractErrors('listMissingStatementHistory', 200, json)).toEqual([]);
  return route.fulfill({ json });
}

let script: string;
test.beforeAll(async () => {
  script = await buildBundle();
});

async function start(
  page: Page,
  answer: (route: Route, id: string, before: string | null) => Promise<void>,
  listAnswers = [listed([first, second])]
) {
  const harness: Harness = { answers: [...listAnswers], pages: [], problems: [] };
  const calls: [string, string | null][] = [];
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      !/^Failed to load resource:|^Failed to load resource$/.test(message.text())
    )
      harness.problems.push(message.text());
  });
  await openPage(page, script, harness);
  await page.route(/\/api\/v1\/missing-statements\/[^/]+\/history(?:\?|$)/, async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    const id = url.pathname.split('/').at(-2)!;
    const before = url.searchParams.get('before_sequence');
    expect(request.method()).toBe('GET');
    expect(request.headers().authorization).toBe('Bearer ' + TOKEN);
    expect([...url.searchParams.keys()]).toEqual(before === null ? [] : ['before_sequence']);
    calls.push([id, before]);
    await answer(route, id, before);
  });
  await expect(page.getByTestId('missing-row')).toHaveCount(2);
  return { calls, harness, problems: harness.problems };
}

const button = (page: Page, code: string) =>
  page.getByRole('button', { name: 'Xem lịch sử vận đơn ' + code });

test('AC-MIS-02-13 rejects a valid-shaped history for a different waybill and retries the requested one', async ({
  page,
}) => {
  let attempts = 0;
  const evidence = await start(page, (route, id) =>
    history(route, ++attempts === 1 ? second.shipment_id : id, [
      entry(3, 'STATEMENT_RECEIVED'),
      entry(2, 'SHIPMENT_NOT_DELIVERED'),
      entry(1, 'OVERDUE_MISSING_COD_SUSPECTED', { causes: ['INITIAL'] }),
    ])
  );
  await button(page, 'GHN1').click();
  const dialog = page.getByRole('dialog', { name: heading });
  await expect(dialog.getByRole('alert')).toContainText('Mã tra cứu');
  await expect(dialog.getByText('Đã nhận bảng kê')).toHaveCount(0);

  await dialog.getByRole('button', { name: 'Tải lại lịch sử' }).click();
  await expect(dialog.getByTestId('history-entry')).toHaveCount(3);
  await expect(dialog.getByText('Đã nhận bảng kê')).toBeVisible();
  const exit = dialog
    .getByTestId('history-entry')
    .filter({ hasText: 'Vận đơn rời trạng thái Đã giao' });
  await expect(exit).toBeVisible();
  await expect(exit.getByText('Đủ điều kiện (A)')).toHaveCount(0);
  await expect(dialog.getByText('Quá hạn, nghi thiếu COD')).toBeVisible();
  await expect(dialog.getByText('Đã có dòng bảng kê')).toBeVisible();
  await expect(dialog.getByText('policy-2026-11').first()).toBeVisible();
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(button(page, 'GHN1')).toBeFocused();
  expect(evidence.calls).toEqual([
    [first.shipment_id, null],
    [first.shipment_id, null],
  ]);
  expect(evidence.problems).toEqual([]);
});

test('AC-MIS-02-14 paging completes on retry and switching waybills aborts and resets the cursor', async ({
  page,
}) => {
  let olderAttempts = 0;
  let releaseOlder!: () => void;
  const olderReply = new Promise<void>((resolve) => {
    releaseOlder = resolve;
  });
  const evidence = await start(page, async (route, id, before) => {
    if (id === second.shipment_id) return history(route, id, []);
    if (before === null) {
      const items = Array.from({ length: 50 }, (_, index) =>
        entry(52 - index, 'OVERDUE_MISSING_COD_SUSPECTED')
      );
      return history(route, id, items, 3);
    }
    olderAttempts += 1;
    if (olderAttempts === 1) {
      const stub = failure(503, 'SERVICE_UNAVAILABLE');
      return route.fulfill({ status: stub.status, json: stub.json });
    }
    if (olderAttempts === 2) {
      return history(route, id, [entry(2, 'BATCH_CLOSED_WAITING_TRANSFER'), entry(1)]);
    }
    await olderReply;
    return history(route, id, [entry(2), entry(1)]);
  });

  // First open: 50 items -> 503 keeps rows -> retry appends remaining 2 entries (52 total)
  await button(page, 'GHN1').click();
  const dialog = page.getByRole('dialog', { name: heading });
  await expect(dialog.getByRole('listitem')).toHaveCount(50);
  await dialog.getByTestId('history-load-older').click();
  await expect(dialog.getByRole('alert')).toContainText('giữ nguyên');
  await expect(dialog.getByRole('listitem')).toHaveCount(50);
  await dialog.getByRole('button', { name: 'Thử tải đánh giá cũ hơn' }).click();
  await expect(dialog.getByRole('listitem')).toHaveCount(52);
  await expect(dialog.getByTestId('history-load-older')).toHaveCount(0);

  // Close and re-open GHN1 to start a slow older-page request, then switch to GHN2 (empty)
  await dialog.getByRole('button', { name: 'Đóng ' + heading }).click();
  await button(page, 'GHN1').click();
  await expect(dialog.getByRole('listitem')).toHaveCount(50);
  await dialog.getByTestId('history-load-older').click();
  await expect.poll(() => evidence.calls.length).toBe(5);
  await dialog.getByRole('button', { name: 'Đóng ' + heading }).click();

  await button(page, 'GHN2').click();
  await expect(dialog.getByTestId('history-empty')).toContainText('Chưa có lần đánh giá nào');
  releaseOlder();
  await expect(dialog.getByRole('listitem')).toHaveCount(0);
  expect(evidence.calls).toEqual([
    [first.shipment_id, null],
    [first.shipment_id, '3'],
    [first.shipment_id, '3'],
    [first.shipment_id, null],
    [first.shipment_id, '3'],
    [second.shipment_id, null],
  ]);
  expect(evidence.problems).toEqual([]);
});

test('AC-MIS-02-15 403 and 404 clear prior history, hide server text, and 404 offers list reload', async ({
  page,
}) => {
  let mode: '403-older' | '404-initial' = '403-older';
  const evidence = await start(
    page,
    (route, id, before) => {
      if (mode === '404-initial') {
        const stub = failure(404, 'RESOURCE_NOT_FOUND');
        return route.fulfill({ status: stub.status, json: stub.json });
      }
      if (before === null) {
        const items = Array.from({ length: 50 }, (_, index) => entry(51 - index));
        return history(route, id, items, 2);
      }
      const stub = failure(403, 'FORBIDDEN');
      return route.fulfill({ status: stub.status, json: stub.json });
    },
    [listed([first, second]), listed([first, second])]
  );

  await button(page, 'GHN1').click();
  const dialog = page.getByRole('dialog', { name: heading });
  await expect(dialog.getByRole('listitem')).toHaveCount(50);
  await dialog.getByTestId('history-load-older').click();
  await expect(dialog.getByTestId('history-error-forbidden')).toContainText(
    'Bạn không có quyền xem lịch sử vận đơn'
  );
  await expect(dialog.getByTestId('history-error-forbidden')).toContainText('corr-403');
  await expect(dialog.getByRole('listitem')).toHaveCount(0);
  await expect(dialog.getByText(SERVER_TEXT)).toHaveCount(0);
  await page.keyboard.press('Escape');

  mode = '404-initial';
  await button(page, 'GHN2').click();
  await expect(dialog.getByTestId('history-error-unavailable')).toContainText(
    'Vận đơn hiện không khả dụng'
  );
  await expect(dialog.getByTestId('history-error-unavailable')).toContainText('corr-404');
  await expect(dialog.getByText(SERVER_TEXT)).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Đóng và tải lại danh sách' }).click();
  await expect(dialog).toBeHidden();
  expect(evidence.harness.pages).toEqual(['1', '1']);
  expect(evidence.problems).toEqual([]);
});

test('AC-MIS-02-16 401 signs out active session, preserves newer tab session, and session change aborts in-flight read', async ({
  page,
}) => {
  let replyKind: 'active-401' | 'stale-401' | 'hold' = 'stale-401';
  let releaseHeld!: () => void;
  const held = new Promise<void>((resolve) => {
    releaseHeld = resolve;
  });
  const evidence = await start(page, async (route, id) => {
    if (replyKind === 'hold') {
      await held;
      return history(route, id, [entry(1)]);
    }
    const stub = failure(401, 'SESSION_INVALID');
    return route.fulfill({ status: stub.status, json: stub.json });
  });

  // Stale tab 401: another tab replaced shipde_token, so newer sign-in is kept intact.
  await page.evaluate((nextToken) => localStorage.setItem('shipde_token', nextToken), NEWER_TOKEN);
  await button(page, 'GHN1').click();
  const dialog = page.getByRole('dialog', { name: heading });
  await expect(dialog.getByTestId('history-error-expired')).toContainText(
    'Phiên đăng nhập đã hết hiệu lực'
  );
  await expect(dialog.getByTestId('history-error-expired')).toContainText('corr-401');
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe(NEWER_TOKEN);
  await page.keyboard.press('Escape');

  // Session switch while history fetch is in-flight closes sheet and aborts stale session read.
  replyKind = 'hold';
  await page.evaluate((tok) => localStorage.setItem('shipde_token', tok), TOKEN);
  await button(page, 'GHN1').click();
  await expect.poll(() => evidence.calls.length).toBe(2);
  await page.evaluate(() => {
    localStorage.removeItem('shipde_token');
    (window as unknown as { __remountSession?: (k: number) => void }).__remountSession?.(1);
  });
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  await expect(dialog).toBeHidden();
  releaseHeld();

  // Active session 401 signs out immediately and clears stored token.
  replyKind = 'active-401';
  await page.evaluate((tok) => {
    localStorage.setItem('shipde_token', tok);
    (window as unknown as { __remountSession?: (k: number) => void }).__remountSession?.(2);
  }, TOKEN);
  await expect(page.getByTestId('missing-row')).toHaveCount(2);
  await button(page, 'GHN1').click();
  await expect(page.getByTestId('state-unauthenticated')).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBeNull();
  expect(evidence.problems).toEqual([]);
});

test('AC-MIS-02-17 keyboard focus loop and mobile 390px layout pass with zero axe violations', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const evidence = await start(page, (route, id) =>
    history(
      route,
      id,
      Array.from({ length: 50 }, (_, index) =>
        entry(51 - index, index === 0 ? 'OVERDUE_MISSING_COD_SUSPECTED' : 'ELIGIBLE_WAITING_BATCH')
      ),
      2
    )
  );

  // Open via keyboard Enter on focused button
  const trigger = button(page, 'GHN1');
  await trigger.focus();
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: heading });
  await expect(dialog.getByRole('listitem')).toHaveCount(50);

  // Focus loop stays inside dialog on Tab / Shift+Tab
  const closeBtn = dialog.getByRole('button', { name: 'Đóng ' + heading });
  const loadOlderBtn = dialog.getByTestId('history-load-older');
  await loadOlderBtn.focus();
  await page.keyboard.press('Tab');
  await expect(closeBtn).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(loadOlderBtn).toBeFocused();

  // Mobile overflow and axe check
  const overflowX = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth
  );
  expect(overflowX).toBeLessThanOrEqual(2);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);

  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  expect(evidence.problems).toEqual([]);
});
