import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { WarehousesController } from '../warehouses/warehouses.controller';
import { WAREHOUSE_LIST_POLICY } from '../warehouses/warehouse-list.policy';
import { WarehousesService } from '../warehouses/warehouses.service';
import { listOrderBy, parseListQuery } from './list-query';

const actor: ActorContext = { userId: 'u-1', merchantId: 'm-1', role: 'WAREHOUSE' };

function fakePrisma(scopes: string[]) {
  const calls: { op: string; args: any }[] = [];
  const record = (op: string, result: unknown) => async (args: any) => {
    calls.push({ op, args });
    return result;
  };
  const prisma = {
    user: { findFirst: record('user.findFirst', { role: 'WAREHOUSE', warehouse_scopes: scopes }) },
    warehouse: { count: record('warehouse.count', 7), findMany: record('warehouse.findMany', []) },
    $transaction: async (ops: Promise<unknown>[], options: unknown) => {
      calls.push({ op: '$transaction', args: options });
      return Promise.all(ops);
    },
  };
  return { prisma, calls };
}

test('AC-COM-02-02 omitted parameters return every row in the legacy order', async () => {
  const query = parseListQuery({ status: 'active' }, WAREHOUSE_LIST_POLICY);
  assert.deepEqual(query, {
    paged: false,
    page: 1,
    limit: 20,
    skip: 0,
    sort: null,
    filters: { status: 'active' },
  });
  const { prisma, calls } = fakePrisma(['*']);
  const res = await new WarehousesService(prisma as any).listWarehouses('m-1', actor, true, 'c');
  assert.deepEqual(res.meta, { correlation_id: 'c', total: 7, page: 1, limit: null });
  const rows = calls.find((c) => c.op === 'warehouse.findMany')!.args;
  assert.equal('skip' in rows || 'take' in rows, false);
  assert.equal(parseListQuery({ page: '2' }, WAREHOUSE_LIST_POLICY).limit, 20);
  assert.deepEqual(listOrderBy(query.sort, [{ is_default: 'desc' }, { created_at: 'asc' }]), [
    { is_default: 'desc' },
    { created_at: 'asc' },
    { id: 'asc' },
  ]);
});

test('AC-COM-02-01 AC-COM-02-04 AC-COM-02-05 one page shares its predicate with the total', async () => {
  const { prisma, calls } = fakePrisma([
    '0f9c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
    'WH-HCM',
    '5A6B7C8D-9E0F-4A1B-8C2D-3E4F5A6B7C8D',
  ]);
  const service = new WarehousesService(prisma as any);
  const query = parseListQuery(
    { page: '3', limit: '2', sort: '-name', status: 'inactive' },
    WAREHOUSE_LIST_POLICY
  );
  const res = await service.listWarehouses('m-1', actor, false, 'corr-1', query);
  assert.deepEqual(res.meta, { correlation_id: 'corr-1', total: 7, page: 3, limit: 2 });
  const count = calls.find((c) => c.op === 'warehouse.count')!.args;
  const rows = calls.find((c) => c.op === 'warehouse.findMany')!.args;
  assert.deepEqual(count.where, rows.where);
  assert.deepEqual(rows.where, {
    merchant_id: 'm-1',
    OR: [
      { id: { in: ['0f9c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f'] } },
      // An uppercase UUID-shaped code matches by code only, never another warehouse's id.
      {
        code: {
          in: [
            '0f9c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
            'WH-HCM',
            '5A6B7C8D-9E0F-4A1B-8C2D-3E4F5A6B7C8D',
          ],
        },
      },
    ],
    status: 'inactive',
  });
  assert.deepEqual(rows.orderBy, [{ name: 'desc' }, { id: 'asc' }]);
  assert.equal(rows.skip, 4);
  assert.equal(rows.take, 2);
  const tx = calls.find((c) => c.op === '$transaction')!.args;
  assert.deepEqual(tx, { isolationLevel: 'RepeatableRead' });
});

test('AC-COM-02-06 an actor without warehouse scopes gets an empty page without a list read', async () => {
  const { prisma, calls } = fakePrisma([]);
  const res = await new WarehousesService(prisma as any).listWarehouses('m-1', actor, false, 'c');
  assert.deepEqual(res, {
    success: true,
    data: [],
    meta: { correlation_id: 'c', total: 0, page: 1, limit: null },
  });
  assert.deepEqual(
    calls.map((c) => c.op),
    ['user.findFirst']
  );
});

test('AC-COM-02-03 malformed, repeated or unsupported input fails closed before any actor or warehouse read', async () => {
  const invalid: Record<string, unknown>[] = [
    { page: '0' },
    { page: '-1' },
    { page: '1.5' },
    { page: '10001' },
    { limit: '101' },
    { limit: 'abc' },
    { limit: ['10', '20'] },
    { sort: 'contact_phone' },
    { sort: '--name' },
    { status: 'deleted' },
    { status: ['active'] },
    { merchant_id: 'm-2' },
  ];
  for (const raw of invalid) {
    const reads: string[] = [];
    const controller = new WarehousesController(
      { listWarehouses: async () => reads.push('service') } as any,
      { resolveActorFromSession: async () => reads.push('actor') } as any
    );
    const res = { status: () => res, json: () => res } as any;
    await assert.rejects(controller.listWarehouses({ query: raw } as any, res), (err: unknown) => {
      assert.ok(err instanceof CanonicalApiException, JSON.stringify(raw));
      assert.equal(err.getStatus(), 400);
      assert.equal(err.code, 'VALIDATION_ERROR');
      assert.equal(err.fields?.length, 1);
      return true;
    });
    assert.deepEqual(reads, [], JSON.stringify(raw));
  }
});
