import AxeBuilder from '@axe-core/playwright';
import { test, expect, type Page, type Route } from '@playwright/test';
import {
  LIST,
  ORIGIN,
  SECRET,
  allow,
  failure,
  list,
  record,
  registerRawImportsHarness,
  serve,
} from './raw-imports-harness';

// FEAT-IMP-01 Slice B3 (D26 to D28): revision history and the replace form over the A3 routes.
registerRawImportsHarness();

const fileA = record(1, { file_name: 'bang-ke-thang-11.csv' });
const fileB = record(2, { file_name: 'bang-ke-thang-11-da-sua.csv' });
const bank = record(3, { file_name: 'sao-ke.csv', source_type: 'BANK_STATEMENT' });
const USER = '11111111-1111-4111-8111-111111111111';

/** The chain of `files` in order, viewed from `viewed`. */
function chain(files: { id: string }[], viewed: number, extra: Record<string, unknown> = {}) {
  const revisions = files.map((f, i) => ({
    raw_import_id: f.id,
    revision: i + 1,
    supersedes_raw_import_id: i === 0 ? null : files[i - 1].id,
    superseded_by_raw_import_id: files[i + 1]?.id ?? null,
    linked_by_user_id: i === 0 ? null : USER,
    linked_at: i === 0 ? null : '2026-12-04T05:00:00.000Z',
  }));
  return {
    json: {
      data: {
        raw_import_id: files[viewed - 1].id,
        revision: viewed,
        is_current: viewed === files.length,
        lineage: {
          lineage_id: files[0].id,
          source_type: 'CARRIER_STATEMENT',
          current_raw_import_id: files[files.length - 1].id,
          revisions,
        },
        ...extra,
      },
      meta: { correlation_id: 'corr-lineage' },
    },
  };
}

type Reply = () => unknown;
/** Serves the list and answers each lineage read and replace command with the next reply. */
async function serveLineage(page: Page, reads: Reply[], commands: Reply[] = []) {
  const sent: { path: string; body: string | null }[] = [];
  await serve(page, () => list([fileA, fileB, bank]));
  // Registered after the harness routes, so they win for the panel's reads and commands.
  for (const [action, replies] of [
    ['lineage', reads],
    ['supersede', commands],
  ] as const) {
    await page.route(`${ORIGIN}${LIST}/*/${action}`, async (route: Route) => {
      const request = route.request();
      expect(request.headers().authorization).toBe('Bearer session-token');
      sent.push({ path: new URL(request.url()).pathname, body: request.postData() });
      const reply = replies.shift();
      if (reply) await route.fulfill((await reply()) as Parameters<Route['fulfill']>[0]);
    });
  }
  return sent;
}

async function replaceAWithB(page: Page) {
  await page.getByRole('button', { name: 'Lịch sử phiên bản bang-ke-thang-11.csv' }).click();
  const panel = page.getByTestId('lineage-panel');
  await panel.getByLabel('Tệp thay thế').selectOption({ label: fileB.file_name });
  await panel.getByRole('checkbox').check();
  await panel.getByRole('button', { name: 'Thay thế' }).click();
  return panel;
}

test('AC-IMP-01-25/26: open a history and replace the current file with a corrected file', async ({
  page,
}) => {
  const sent = await serveLineage(
    page,
    [() => chain([fileA], 1)],
    [() => ({ status: 201, ...chain([fileA, fileB], 2, { replayed: false }) })]
  );
  await page.getByRole('button', { name: 'Lịch sử phiên bản bang-ke-thang-11.csv' }).click();
  const panel = page.getByTestId('lineage-panel');
  await expect(panel.getByTestId('revision-1')).toContainText('Bản gốc');
  await expect(panel.getByTestId('revision-1')).toContainText('Hiện hành · Đang xem');
  const options = panel.getByLabel('Tệp thay thế').locator('option');
  await expect(options).toHaveText(['Chọn tệp', fileB.file_name]);
  await panel.getByLabel('Tệp thay thế').selectOption({ label: fileB.file_name });
  const submit = panel.getByRole('button', { name: 'Thay thế' });
  await expect(submit).toBeDisabled();
  await panel.getByRole('checkbox').check();
  await submit.click();
  await expect(panel.getByTestId('replace-done')).toContainText('nay là phiên bản 2');
  await expect(panel.getByTestId('revision-1')).toContainText('bang-ke-thang-11.csv');
  await expect(panel.getByTestId('revision-1')).toContainText('Đã được thay');
  await expect(panel.getByTestId('revision-2')).toContainText('Hiện hành · Đang xem');
  await expect(panel.getByTestId('replace-no-candidate')).toBeVisible();
  expect(sent).toEqual([
    { path: `${LIST}/${fileA.id}/lineage`, body: null },
    {
      path: `${LIST}/${fileA.id}/supersede`,
      body: JSON.stringify({ replacement_raw_import_id: fileB.id }),
    },
  ]);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('AC-IMP-01-25: an off-contract history fails whole; a superseded file has no form', async ({
  page,
}) => {
  const gap = chain([fileA, fileB], 1);
  gap.json.data.lineage.revisions[1].revision = 3;
  await serveLineage(page, [() => gap, () => chain([fileA, fileB], 1)]);
  await page.getByRole('button', { name: 'Lịch sử phiên bản bang-ke-thang-11.csv' }).click();
  const panel = page.getByTestId('lineage-panel');
  await expect(
    panel.getByTestId('lineage-error').getByText('corr-lineage', { exact: true })
  ).toBeHidden();
  const reference1 = panel.getByTestId('lineage-error').locator('details');
  if ((await reference1.getAttribute('open')) === null) {
    await reference1.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  }
  await expect(
    panel.getByTestId('lineage-error').getByText('corr-lineage', { exact: true })
  ).toBeVisible();
  await expect(panel.getByTestId('lineage-table')).toHaveCount(0);
  await panel.getByRole('button', { name: 'Tải lại lịch sử' }).click();
  await expect(panel.getByTestId('revision-1')).toContainText('Đã được thay · Đang xem');
  await expect(panel.getByTestId('replace-not-current')).toContainText('phiên bản hiện hành là 2');
  await expect(panel.getByRole('button', { name: 'Thay thế' })).toHaveCount(0);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('AC-IMP-01-27: a lineage conflict retries the same command; the replay says nothing new', async ({
  page,
}) => {
  allow(page, 409);
  const sent = await serveLineage(
    page,
    [() => chain([fileA], 1)],
    [
      () => failure(409, 'RAW_IMPORT_LINEAGE_CONFLICT'),
      () => chain([fileA, fileB], 2, { replayed: true }),
    ]
  );
  const panel = await replaceAWithB(page);
  const failed = panel.getByTestId('replace-failed');
  await expect(failed).toContainText('Chuỗi phiên bản vừa thay đổi');
  await expect(failed.getByText('corr-409', { exact: true })).toBeHidden();
  const reference2 = failed.locator('details');
  if ((await reference2.getAttribute('open')) === null) {
    await reference2.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  }
  await expect(failed.getByText('corr-409', { exact: true })).toBeVisible();
  await expect(failed).not.toContainText(SECRET);
  await panel.getByRole('button', { name: 'Thử thay lại' }).click();
  await expect(panel.getByTestId('replace-done')).toContainText('đã được ghi nhận trước đó');
  const commands = sent.filter((s) => s.path.endsWith('/supersede'));
  expect(commands).toHaveLength(2);
  expect(commands[1]).toEqual(commands[0]);
  expect((await new AxeBuilder({ page }).analyze()).violations).toEqual([]);
});

test('AC-IMP-01-27: already superseded offers no retry and reloads; a 403 locks the screen', async ({
  page,
}) => {
  allow(page, 409, 403);
  const sent = await serveLineage(
    page,
    [() => chain([fileA], 1), () => chain([fileA, fileB], 1), () => failure(403, 'FORBIDDEN')],
    [() => failure(409, 'RAW_IMPORT_ALREADY_SUPERSEDED')]
  );
  const panel = await replaceAWithB(page);
  await expect(panel.getByTestId('replace-failed')).toContainText('đã được thay bằng một tệp khác');
  await expect(panel.getByRole('button', { name: 'Thử thay lại' })).toHaveCount(0);
  await expect(panel.getByTestId('replace-not-current')).toBeVisible();
  expect(sent.filter((s) => s.path.endsWith('/lineage'))).toHaveLength(2);
  await page.getByRole('button', { name: 'Lịch sử phiên bản bang-ke-thang-11-da-sua.csv' }).click();
  await expect(
    page.getByTestId('state-forbidden').getByText('corr-403', { exact: true })
  ).toBeHidden();
  const reference3 = page.getByTestId('state-forbidden').locator('details');
  if ((await reference3.getAttribute('open')) === null) {
    await reference3.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  }
  await expect(
    page.getByTestId('state-forbidden').getByText('corr-403', { exact: true })
  ).toBeVisible();
  await expect(page.getByTestId('raw-import-table')).toHaveCount(0);
});

test('AC-IMP-01-27: a 401 on replace signs out and keeps its lookup code', async ({ page }) => {
  allow(page, 401);
  await serveLineage(page, [() => chain([fileA], 1)], [() => failure(401, 'SESSION_INVALID')]);
  await replaceAWithB(page);
  const signedOut = page.getByTestId('signed-out');
  await expect(signedOut.getByText('corr-401', { exact: true })).toBeHidden();
  const reference4 = signedOut.locator('details');
  if ((await reference4.getAttribute('open')) === null) {
    await reference4.getByText('Chi tiết kỹ thuật', { exact: true }).click();
  }
  await expect(signedOut.getByText('corr-401', { exact: true })).toBeVisible();
  await expect(page.getByTestId('lineage-panel')).toHaveCount(0);
});
