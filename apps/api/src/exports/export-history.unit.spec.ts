import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { ExportsService } from './exports.service';
import { parseExportHistoryQuery } from './export-history.query';
import type { ExportHistoryRow } from './export-history';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';

const SHOP = '0b9a4c1e-1111-4a4a-8a8a-000000000001';
const actor = { userId: 'u-1', merchantId: SHOP, role: 'CUSTOM' };

function row(n: number, extra: Partial<ExportHistoryRow> = {}): ExportHistoryRow {
  return {
    id: `0b9a4c1e-2222-4a4a-8a8a-00000000000${n}`,
    user_id: 'u-1',
    resource: 'warehouses',
    format: 'csv',
    status: 'completed',
    filters: { status: 'active', __unmasked_pii: false, __worker_lease: 'secret-lease' },
    total_rows: 3,
    processed_rows: 3,
    succeeded_rows: 2,
    failed_rows: 1,
    file_name: 'warehouses.csv',
    file_size_bytes: 120,
    checksum_sha256: 'a'.repeat(64),
    error_code: null,
    rule_version: 'v1',
    created_at_us: `2026-12-04T08:00:0${n}.123456Z`,
    completed_at: new Date('2026-12-04T08:00:10Z'),
    expires_at: new Date('2026-12-05T08:00:00Z'),
    ...extra,
  };
}

function setup(permissions: string[], rows: ExportHistoryRow[] = [row(1)]) {
  const queries: Prisma.Sql[] = [];
  const prisma = {
    $queryRaw: (strings: TemplateStringsArray, ...values: unknown[]) => {
      queries.push(Prisma.sql(strings, ...values));
      return Promise.resolve(rows);
    },
  } as unknown as PrismaService;
  const rbac = {
    actorHasPermissions: (_: unknown, required: string[]) =>
      Promise.resolve(required.every((p) => permissions.includes(p))),
  } as unknown as RbacService;
  const service = new ExportsService(prisma, rbac);
  const list = (raw: Record<string, unknown> = {}) =>
    service.listExportJobs(SHOP, actor, parseExportHistoryQuery(raw, SHOP), 'corr-1');
  return { list, queries };
}

test('AC-COM-05-18 lists only the resources the viewer can export now, inside the session merchant', async () => {
  const { list, queries } = setup(['iam:shop_config']);
  const page = await list();
  assert.equal(page.data.items.length, 1);
  assert.equal(page.meta.correlation_id, 'corr-1');
  const [sql] = queries;
  assert.ok(sql);
  assert.ok(sql.text.includes('merchant_id = $1::uuid'));
  assert.ok(sql.text.includes('expires_at IS NULL OR expires_at > now()'));
  assert.ok(sql.text.includes('ORDER BY created_at DESC, id DESC'));
  assert.deepEqual(sql.values.slice(0, 2), [SHOP, 'warehouses']);
  assert.equal(sql.values.at(-1), 26);
});

test('AC-COM-05-06 history refuses a viewer with no export permission or a forbidden resource filter', async () => {
  for (const [permissions, raw] of [
    [[], {}],
    [['iam:shop_config'], { resource: 'users' }],
    [['iam:manage_users'], { resource: 'warehouses' }],
  ] as const) {
    const { list, queries } = setup([...permissions]);
    await assert.rejects(list(raw), (err: any) => {
      assert.equal(err.getStatus(), 403);
      assert.equal(err.code, 'FORBIDDEN');
      return true;
    });
    assert.equal(queries.length, 0, 'no export row is read');
  }
  const both = setup(['iam:shop_config', 'iam:manage_users']);
  await both.list({ resource: 'users', status: 'failed' });
  assert.deepEqual(both.queries[0]?.values.slice(0, 3), [SHOP, 'users', 'failed']);
});

test('AC-COM-05-18 items are summaries with masked filters and a truthful download link', async () => {
  const unmaskedFile = row(2, {
    resource: 'users',
    filters: { role: 'owner@shopde.test', __unmasked_pii: true },
  });
  const failed = row(3, { status: 'failed', error_code: 'PROCESSING_TIMEOUT' });
  const { list } = setup(['iam:shop_config', 'iam:manage_users'], [row(1), unmaskedFile, failed]);
  const [masked, unmasked, broken] = (await list()).data.items;
  assert.ok(masked && unmasked && broken);
  for (const item of [masked, unmasked, broken]) {
    for (const hidden of ['row_results', 'metadata', 'error_message', 'merchant_id', 'file_data'])
      assert.ok(!(hidden in item), hidden + ' leaked');
    assert.ok(!JSON.stringify(item).includes('__'), 'internal filter marker leaked');
  }
  assert.deepEqual(masked.filters, { status: 'active' });
  assert.equal(masked.download_url, `/api/v1/exports/${masked.id}/download`);
  assert.equal(masked.created_at, '2026-12-04T08:00:01.123Z');
  assert.equal(masked.expires_at, '2026-12-05T08:00:00.000Z');
  assert.notEqual(unmasked.filters?.role, 'owner@shopde.test');
  assert.equal(unmasked.download_url, undefined, 'download would refuse without pii:unmask');
  assert.equal(broken.download_url, undefined);
  assert.equal(broken.error_code, 'PROCESSING_TIMEOUT');

  const privileged = setup(['iam:manage_users', 'pii:unmask'], [unmaskedFile]);
  const [plain] = (await privileged.list()).data.items;
  assert.equal(plain?.filters?.role, 'owner@shopde.test');
  assert.equal(plain?.download_url, `/api/v1/exports/${unmaskedFile.id}/download`);
});

test('AC-COM-05-19 next_cursor continues after the last item of a full page', async () => {
  const { list, queries } = setup(['iam:shop_config'], [row(1), row(2), row(3)]);
  const page = await list({ limit: '2', status: 'completed' });
  assert.equal(page.data.items.length, 2);
  const cursor = page.data.next_cursor;
  assert.ok(cursor);
  assert.equal(queries[0]?.values.at(-1), 3, 'reads one extra row to detect a next page');
  const next = parseExportHistoryQuery({ limit: '2', status: 'completed', cursor }, SHOP);
  assert.deepEqual(next.cursor, { time: row(2).created_at_us, id: row(2).id });
  await list({ limit: '2', status: 'completed', cursor });
  assert.ok(queries[1]?.text.includes('(created_at, id) < ('));
  assert.deepEqual(queries[1]?.values.slice(-3), [row(2).created_at_us, row(2).id, 3]);

  const last = setup(['iam:shop_config'], [row(1)]);
  assert.equal((await last.list({ limit: '2' })).data.next_cursor, null);
});
