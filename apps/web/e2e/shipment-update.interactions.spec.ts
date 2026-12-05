import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { contractErrors } from './openapi-response';
import { ID, ORIGIN, draft, failure, versions, type Stub } from './shipment-draft-fixtures';
import { update, weighed } from './shipment-update-fixtures';

// FEAT-SHP-05 Slice B (AC-SHP-05-10): the real DraftSection with the UpdateSection action against
// stubbed draft and update answers, each checked against its OpenAPI response schema before it is
// served; every other request gets an empty page. The screen asks to confirm a requote, freezes one
// key with one body, resends exactly that after an unknown outcome and shows each outcome in fixed
// words.
type Queued = Stub | 'timeout';
let script = '';
let gets: Stub[] = [];
let updates: Queued[] = [];
const sent = new WeakMap<Page, { key: string; body: unknown }[]>();
const problems = new WeakMap<Page, string[]>();
const created = (version: number, extra: object = {}) =>
  draft(version, { status: 'CREATED', ...extra });

test.beforeAll(async () => {
  const { build } = createRequire(resolve('package.json'))('esbuild');
  const bundle = await build({
    stdin: {
      contents: `import React from 'react';
        import { createRoot } from 'react-dom/client';
        import { DraftSection } from './src/features/shipment-drafts/DraftSection';
        import { UpdateSection } from './src/features/shipment-update/UpdateSection';
        const expired = () => sessionStorage.setItem('expired', '1');
        createRoot(document.getElementById('root')).render(
          <DraftSection id="${ID}" token="tok-1" onExpired={expired}
            action={(c) => c.draft.status === 'CREATED'
              ? <UpdateSection token="tok-1" onExpired={expired} draft={c.draft} refresh={c.refresh} />
              : null} />);`,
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
  await page.route(`${ORIGIN}/api/v1/shipment-drafts/**`, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    expect(request.headers().authorization).toBe('Bearer tok-1');
    if (path.endsWith('/versions')) return serve(route, 'listShipmentDraftVersions', versions(3));
    if (request.method() === 'GET')
      return serve(route, 'getShipmentDraft', gets.shift() ?? created(3));
    expect(request.method()).toBe('POST');
    expect(path).toBe(`/api/v1/shipment-drafts/${ID}/update`);
    sent.get(page)?.push({
      key: request.headers()['idempotency-key'],
      body: request.postDataJSON(),
    });
    const next = updates.shift();
    if (!next || next === 'timeout') return route.abort('timedout');
    return serve(route, 'updateCreatedShipment', next);
  });
});

test.afterEach(async ({ page }) => {
  expect(problems.get(page)).toEqual([]);
});

async function open(page: Page, queues: { get?: Stub[]; update?: Queued[] }) {
  gets = queues.get ?? [];
  updates = queues.update ?? [];
  await page.goto(`${ORIGIN}/`);
  await page.addScriptTag({ content: script });
  await expect(page.getByTestId('update-section')).toBeVisible();
}
const sendButton = (page: Page) => page.getByTestId('update-send');
const outcome = (page: Page) => page.getByTestId('update-outcome');

test('a note change is sent alone, without a requote, and the applied version is shown', async ({
  page,
}) => {
  await open(page, {
    get: [created(3), created(4, { note: 'Gọi trước khi giao' })],
    update: [update('UPDATED', 3)],
  });
  await page.locator('#update-note').fill('Gọi trước khi giao');
  await expect(page.getByTestId('update-requote')).toHaveCount(0);
  await sendButton(page).click();
  await expect(outcome(page)).toContainText('Đã cập nhật vận đơn (phiên bản 4)');
  await expect(page.getByTestId('draft-version')).toHaveText('Phiên bản 4');
  const calls = sent.get(page) ?? [];
  expect(calls).toEqual([{ key: calls[0]?.key, body: { version: 3, note: 'Gọi trước khi giao' } }]);
  expect(calls[0]?.key).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
});

test('a weight change needs the requote confirmation and shows that a requote is still needed', async ({
  page,
}) => {
  await open(page, {
    get: [created(3), created(4, { weight_gram: 900 })],
    update: [weighed(3, null)],
  });
  await page.locator('#update-weight_gram').fill('900');
  await expect(page.getByTestId('update-requote')).toContainText('khối lượng (gram)');
  await expect(sendButton(page)).toBeDisabled();
  expect(sent.get(page)).toEqual([]);
  await page.getByTestId('update-requote').locator('input').check();
  await sendButton(page).click();
  await expect(outcome(page)).toHaveAttribute('data-status', 'UPDATED');
  await expect(outcome(page)).toContainText('cần báo giá lại');
  const calls = sent.get(page) ?? [];
  expect(calls.map((c) => c.body)).toEqual([
    { version: 3, weight_gram: 900, confirm_requote: true },
  ]);
});

test('an unanswered update freezes its key and body, and only that is resent', async ({ page }) => {
  await open(page, {
    update: ['timeout', update('UPDATE_OUTCOME_UNKNOWN', 3)],
  });
  await page.locator('#update-note').fill('Gọi trước khi giao');
  await sendButton(page).click();
  await expect(page.getByTestId('update-error')).toContainText('Chưa rõ thay đổi');
  await expect(sendButton(page)).toHaveCount(0);
  await expect(page.locator('#update-note')).toHaveAttribute('readonly', '');
  await page.getByTestId('update-check-again').click();
  await expect(outcome(page)).toContainText('đang tự đối soát');
  await expect(page.getByTestId('update-check-again')).toBeVisible();
  await expect(sendButton(page)).toHaveCount(0);
  const calls = sent.get(page) ?? [];
  expect(calls).toHaveLength(2);
  expect(calls[1]).toEqual(calls[0]);
});

test('a parcel past pickup says to contact the carrier, never the server message', async ({
  page,
}) => {
  await open(page, {
    update: [
      failure(409, 'SHIPMENT_NOT_UPDATABLE', { next_action: 'CONTACT_CARRIER' }),
      update('UPDATED', 3),
    ],
  });
  await page.locator('#update-note').fill('Gọi trước khi giao');
  await sendButton(page).click();
  const error = page.getByTestId('update-error');
  await expect(error).toContainText('Liên hệ hãng vận chuyển');
  await expect(error).not.toContainText('backend diagnostic');
  await expect(error).toContainText('corr-409');
  // Nothing was recorded, so the key is let go: a later press is a new command.
  await sendButton(page).click();
  await expect(outcome(page)).toHaveAttribute('data-status', 'UPDATED');
  const calls = sent.get(page) ?? [];
  expect(calls).toHaveLength(2);
  expect(calls[1]?.key).not.toBe(calls[0]?.key);
});
