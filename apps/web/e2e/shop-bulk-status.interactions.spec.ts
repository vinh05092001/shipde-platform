import AxeBuilder from '@axe-core/playwright';
import { readFile } from 'node:fs/promises';
import { expect, test, type Route } from '@playwright/test';
import * as branches from './branch-list-fixtures';
import * as warehouses from './warehouse-list-fixtures';

for (const entity of ['branches', 'warehouses'] as const) {
  test.describe(entity, () => {
    const fixture = entity === 'branches' ? branches : warehouses;
    const noun = entity === 'branches' ? 'chi nhánh' : 'kho hàng';
    const all = 'Chọn tất cả trên trang này';
    const origin = 'https://shop-bulk.test';
    let script: string;
    let allowed: boolean;
    let requests: { body: Record<string, unknown>; key: string }[];
    let write: (route: Route) => Promise<void>;
    let problems: string[];
    let listReads: number;
    test.beforeAll(async () => {
      script = await fixture.buildPageScript(origin);
    });
    test.beforeEach(async ({ page }) => {
      allowed = true;
      listReads = 0;
      requests = [];
      problems = [];
      write = async (route) => {
        throw new Error('Unexpected bulk request ' + route.request().method());
      };
      const url = origin + '/settings/' + entity;
      page.on('pageerror', (e) => problems.push(e.message));
      page.on('console', (m) => {
        if (
          m.type() === 'error' &&
          !/^Failed to load resource: the server responded with a status of (400|401|403|503)/.test(
            m.text()
          )
        )
          problems.push(m.text());
      });
      await page.route('**/*', async (route) => {
        const req = route.request();
        const u = new URL(req.url());
        if (req.url() === url)
          return route.fulfill({
            contentType: 'text/html',
            body: '<html lang="vi"><title>Cài đặt</title><main id="root"></main></html>',
          });
        if (u.origin === origin) {
          if (req.method() === 'GET' && u.pathname === fixture.LIST) {
            listReads++;
            const q = Object.fromEntries(u.searchParams);
            return fixture.reply(
              route,
              200,
              entity === 'branches'
                ? branches.pageFor(q, 2, 'ACTIVE', allowed)
                : warehouses.pageFor(q, 2)
            );
          }
          if (entity === 'warehouses' && req.method() === 'GET') {
            if (u.pathname === '/api/v1/me')
              return fixture.reply(route, 200, { data: { role: 'CUSTOM', custom_role_id: 'r' } });
            if (u.pathname === '/api/v1/roles')
              return fixture.reply(route, 200, {
                data: {
                  roles: [
                    {
                      id: 'r',
                      code: null,
                      is_system: false,
                      permissions: [{ code: allowed ? 'iam:shop_config' : 'iam:manage_users' }],
                    },
                  ],
                },
              });
          }
          if (u.pathname === '/api/v1/bulk-actions' && req.method() === 'POST') {
            expect(req.headers().authorization).toMatch(/^Bearer /);
            requests.push({ body: req.postDataJSON(), key: req.headers()['idempotency-key'] });
            return write(route);
          }
        }
        problems.push(req.method() + ' ' + u.pathname);
        return route.abort();
      });
      await page.goto(url);
      await page.evaluate(() => {
        const exp = Math.floor(Date.now() / 1000) + 3600;
        localStorage.setItem('shipde_token', 'e30.' + btoa(JSON.stringify({ exp })) + '.synthetic');
        localStorage.setItem('shipde_user', JSON.stringify({ id: 'fixture-user', role: 'CUSTOM' }));
        localStorage.setItem(
          'shipde_merchant',
          JSON.stringify({ id: '44444444-aaaa-4bbb-8ccc-000000000001', name: 'Shop thử nghiệm' })
        );
      });
    });
    test.afterEach(() => expect(problems).toEqual([]));

    function result(action: string, succeeded_ids: string[], failed_ids: string[]) {
      return {
        data: {
          batch_id: fixture.id(99),
          entity_type: entity,
          action,
          total_count: succeeded_ids.length + failed_ids.length,
          success_count: succeeded_ids.length,
          failure_count: failed_ids.length,
          is_partial_failure: !!(succeeded_ids.length && failed_ids.length),
          succeeded_ids,
          failed_ids,
          results: [
            ...succeeded_ids.map((id) => ({ id, status: 'SUCCEEDED' })),
            ...failed_ids.map((id) => ({
              id,
              status: 'FAILED',
              error: {
                code:
                  action === 'export_csv'
                    ? 'SCOPE_FORBIDDEN'
                    : 'CANNOT_DEACTIVATE_DEFAULT_' +
                      (entity === 'branches' ? 'BRANCH' : 'WAREHOUSE'),
                message: fixture.SERVER_TEXT,
              },
            })),
          ],
        },
      };
    }

    const exportButton = 'Xuất CSV đã chọn';
    const header =
      entity === 'branches'
        ? 'id,name,code,phone_masked,status,is_default,created_at'
        : 'id,name,code,contact_name_masked,contact_phone_masked,district,city,status,is_default,created_at';
    function csvRow(id: string) {
      const contact = entity === 'branches' ? '090****321' : 'N***,090****321,Quận 5,Hà Nội';
      return (
        id +
        ',"Điểm ""Bắc"",\r\ntầng 2",CN-1,' +
        contact +
        ',ACTIVE,false,2026-12-01T00:00:00.000Z\r\n'
      );
    }
    const csv = (ids: string[]) => header + '\r\n' + ids.map(csvRow).join('');
    function exported(ok: string[], failed: string[], content: unknown = csv(ok)) {
      const { data } = result('export_csv', ok, failed);
      return { data: { ...data, csv: content } };
    }

    test('downloads only validated server CSV and retries skipped rows without reloading', async ({
      page,
    }) => {
      await page.addScriptTag({ content: script });
      const button = page.getByRole('button', { name: exportButton, exact: true });
      await expect(button).toHaveCount(0);
      await page.getByRole('checkbox', { name: all }).check();
      await expect(button).toBeVisible();
      const [one, two] = [fixture.id(1), fixture.id(2)];
      write = (r) => fixture.reply(r, 503, {});
      await button.click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByRole('alert')).toContainText('CSV');
      const hold = branches.hold();
      write = hold.handler;
      await dialog.getByRole('button', { name: 'Thử lại yêu cầu' }).click();
      await expect(dialog.getByRole('status')).toContainText('Đang');
      await expect.poll(hold.count).toBe(1);
      await hold.release(0, (route) => fixture.reply(route, 200, exported([two], [one])));
      await expect(dialog).toContainText('SCOPE_FORBIDDEN');
      await expect(dialog).not.toContainText(fixture.SERVER_TEXT);
      expect(requests[0].body).toEqual({
        entity_type: entity,
        action: 'export_csv',
        ids: [one, two],
      });
      expect(requests[0].key).toBeTruthy();
      expect(requests[1]).toEqual(requests[0]);
      const downloading = page.waitForEvent('download');
      await dialog.getByRole('button', { name: 'Tải CSV', exact: true }).click();
      const download = await downloading;
      expect(download.suggestedFilename()).toBe(
        entity === 'branches' ? 'chi-nhanh-da-chon.csv' : 'kho-hang-da-chon.csv'
      );
      expect(await readFile((await download.path())!, 'utf8')).toBe(csv([two]));
      expect(
        (await new AxeBuilder({ page }).include('dialog[open], [role="dialog"]').analyze())
          .violations
      ).toEqual([]);
      write = (r) => fixture.reply(r, 200, exported([], [one]));
      await dialog.getByRole('button', { name: 'Thử lại 1 mục thất bại' }).click();
      await expect(dialog).toContainText('SCOPE_FORBIDDEN');
      await expect(dialog.getByRole('button', { name: 'Tải CSV' })).toHaveCount(0);
      expect(requests[2].body).toEqual({ entity_type: entity, action: 'export_csv', ids: [one] });
      expect(requests[2].key).not.toBe(requests[0].key);
      await dialog.getByRole('button', { name: 'Đóng kết quả', exact: true }).click();
      await expect(page.getByRole('checkbox', { name: all })).toBeChecked();
      expect(listReads).toBe(1);
    });

    test('refuses malformed CSV, replays the selected command and locks on denial', async ({
      page,
    }) => {
      await page.addScriptTag({ content: script });
      const [one, two] = [fixture.id(1), fixture.id(2)];
      await page
        .getByRole('checkbox', { name: new RegExp(entity === 'branches' ? 'BR-2' : 'WH-2') })
        .check();
      let submit = page.getByRole('button', { name: exportButton });
      for (const content of [
        null,
        csv([one]),
        csv([]),
        csv([two, two]),
        csv([two]).replace('name,code', 'code,name'),
        csv([two]).replace('CN-1,', ''),
        csv([two]).replace('CN-1', '"open'),
        csv([two]).replace('CN-1', '=1+1'),
        csv([two]).replace('090****321', '0907654321'),
        ...(entity === 'warehouses' ? [csv([two]).replace('N***', 'Nguyễn')] : []),
      ]) {
        write = (r) => fixture.reply(r, 200, exported([two], [], content));
        await submit.click();
        await expect(page.getByRole('alert')).toContainText('CSV');
        await expect(page.getByRole('button', { name: 'Tải CSV' })).toHaveCount(0);
        submit = page.getByRole('button', { name: 'Thử lại yêu cầu' });
      }
      write = (r) => fixture.reply(r, 403, {});
      await submit.click();
      await expect(page.getByRole('alert')).toContainText('quyền');
      await expect(page.getByRole('checkbox', { name: all })).toHaveCount(0);
      expect(requests[0].body).toEqual({ entity_type: entity, action: 'export_csv', ids: [two] });
      expect(
        requests.every(
          (req) =>
            req.key === requests[0].key &&
            JSON.stringify(req.body) === JSON.stringify(requests[0].body)
        )
      ).toBe(true);
      expect(listReads).toBe(1);
    });

    test('confirms suspension and retries only the reported failures', async ({ page }) => {
      await page.addScriptTag({ content: script });
      await page.getByRole('checkbox', { name: all }).check();
      await page.getByRole('button', { name: 'Bỏ chọn' }).click();
      await expect(page.getByRole('button', { name: 'Bỏ chọn' })).toHaveCount(0);
      await page.getByRole('checkbox', { name: all }).check();
      await page
        .getByRole('region', { name: 'Chọn ' + noun })
        .getByRole('button', { name: 'Tạm ngưng', exact: true })
        .click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('2 ' + noun);
      const audit = await new AxeBuilder({ page })
        .include('dialog[open], [role="dialog"]')
        .analyze();
      expect(audit.violations).toEqual([]);
      await dialog.getByRole('button', { name: 'Quay lại' }).click();
      expect(requests).toHaveLength(0);
      await page
        .getByRole('region', { name: 'Chọn ' + noun })
        .getByRole('button', { name: 'Tạm ngưng', exact: true })
        .click();
      const hold = branches.hold();
      write = hold.handler;
      await dialog.getByRole('button', { name: 'Tạm ngưng 2 ' + noun, exact: true }).dblclick();
      await expect(dialog.getByRole('status')).toContainText('Đang xử lý');
      expect(requests).toHaveLength(1);
      expect(requests[0].body).toEqual({
        entity_type: entity,
        action: 'deactivate',
        ids: [fixture.id(1), fixture.id(2)],
        confirm: true,
      });
      await hold.release(0, (r) =>
        fixture.reply(r, 200, result('deactivate', [fixture.id(2)], [fixture.id(1)]))
      );
      await expect(dialog).toContainText('CANNOT_DEACTIVATE_DEFAULT_');
      await expect(dialog).not.toContainText(fixture.SERVER_TEXT);
      await dialog.getByRole('button', { name: 'Thử lại 1 mục thất bại' }).click();
      expect(requests).toHaveLength(1);
      write = (r) => fixture.reply(r, 200, result('deactivate', [fixture.id(1)], []));
      await dialog.getByRole('button', { name: 'Tạm ngưng 1 ' + noun, exact: true }).click();
      await expect(dialog).toContainText('1 thành công');
      expect(requests[1].body).toEqual({
        entity_type: entity,
        action: 'deactivate',
        ids: [fixture.id(1)],
        confirm: true,
      });
      expect(requests[1].key).not.toBe(requests[0].key);
      await dialog.getByRole('button', { name: 'Đóng kết quả', exact: true }).click();
      await expect.poll(() => listReads).toBe(2);
      await expect(page.getByRole('checkbox', { name: all })).not.toBeChecked();
    });

    test('replays an uncertain activation with the same key and locks on 403', async ({ page }) => {
      await page.addScriptTag({ content: script });
      await page.getByRole('checkbox', { name: all }).check();
      write = (r) => fixture.reply(r, 503, {});
      await page.getByRole('button', { name: 'Kích hoạt', exact: true }).click();
      const retry = page.getByRole('button', { name: 'Thử lại yêu cầu' });
      await expect(retry).toBeVisible();
      write = (r) => fixture.reply(r, 403, {});
      await retry.click();
      await expect(page.getByRole('alert')).toContainText('quyền');
      expect(requests).toHaveLength(2);
      expect(requests[1]).toEqual(requests[0]);
      expect(requests[0].key).toMatch(/^[\da-f-]{36}$/);
      expect(requests[0].body).toEqual({
        entity_type: entity,
        action: 'activate',
        ids: [fixture.id(1), fixture.id(2)],
      });
      await expect(page.getByRole('checkbox', { name: all })).toHaveCount(0);
    });
    test('keeps selection on validation errors and clears it when the page changes', async ({
      page,
    }) => {
      await page.addScriptTag({ content: script });
      const row = page.getByRole('checkbox', {
        name: new RegExp(fixture === branches ? 'BR-2' : 'WH-2'),
      });
      await row.check();
      await expect(page.getByRole('checkbox', { name: all })).toBeChecked({ indeterminate: true });
      write = (route) => fixture.reply(route, 400, {});
      await page.getByRole('button', { name: 'Kích hoạt', exact: true }).click();
      await page.getByRole('button', { name: 'Quay lại', exact: true }).click();
      await expect(row).toBeChecked();
      await page
        .getByTestId((entity === 'branches' ? 'branch' : 'warehouse') + '-sort')
        .selectOption('code');
      await expect(row).not.toBeChecked();
      expect(requests[0].body.ids).toEqual([fixture.id(2)]);
    });

    test('rejects a mismatched result and reports the replayed activation', async ({ page }) => {
      await page.addScriptTag({ content: script });
      await page.getByRole('checkbox', { name: all }).check();
      write = (r) => fixture.reply(r, 200, result('activate', [fixture.id(1), fixture.id(9)], []));
      await page.getByRole('button', { name: 'Kích hoạt', exact: true }).click();
      await expect(page.getByRole('dialog')).toContainText('Chưa xác minh');
      write = (r) => {
        const outcome = result('activate', [fixture.id(1), fixture.id(2)], []);
        Object.assign(outcome.data.results[0], { data: { note: 'ALREADY_ACTIVE' } });
        return fixture.reply(r, 200, outcome);
      };
      await page.getByRole('button', { name: 'Thử lại yêu cầu' }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('2 thành công');
      await expect(dialog).toContainText('Đã hoạt động từ trước');
      await expect(dialog).toContainText('Đã kích hoạt');
      expect(requests[1]).toEqual(requests[0]);
    });

    test('a late 401 preserves a newer signed-in session', async ({ page }) => {
      await page.addScriptTag({ content: script });
      await page.getByRole('checkbox', { name: all }).check();
      const hold = branches.hold();
      write = hold.handler;
      await page.getByRole('button', { name: 'Kích hoạt', exact: true }).click();
      await expect.poll(hold.count).toBe(1);
      await page.evaluate(() => {
        localStorage.setItem('shipde_token', 'new-synthetic-session');
        window.dispatchEvent(new StorageEvent('storage', { key: 'shipde_token' }));
      });
      await hold.release(0, (r) => fixture.reply(r, 401, {}));
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(page.getByRole('checkbox', { name: all })).toHaveCount(0);
      expect(await page.evaluate(() => localStorage.getItem('shipde_token'))).toBe(
        'new-synthetic-session'
      );
    });

    test('keeps bulk controls hidden without the shop configuration grant', async ({ page }) => {
      allowed = false;
      await page.addScriptTag({ content: script });
      await expect(
        page.getByTestId(entity === 'branches' ? 'branch-list-grid' : 'warehouse-list-state')
      ).toBeVisible();
      await expect(page.getByRole('checkbox', { name: all })).toHaveCount(0);
      expect(requests).toHaveLength(0);
    });
  });
}
