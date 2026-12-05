import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { describe, it } from 'node:test';
import type { OrderIngestionRow } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { historyQuery, readsEveryBatch, rowOutcome, storeOutcomes } from './ingest-history';
import type { OrderScopes } from './order-scope';
import { OrdersIngestHistoryService } from './orders.ingest-history.service';

const ALL = { all: true, ids: [] };
const NONE = { all: false, ids: [] };
const scopes = (over: Partial<OrderScopes>): OrderScopes => ({
  tenantWide: false,
  branches: ALL,
  warehouses: ALL,
  ...over,
});

function refused(run: () => unknown) {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    return { code: error.code, fields: error.fields ?? [], body: error.getResponse() };
  }
  assert.fail('expected a 400');
}

const rows: OrderIngestionRow[] = [
  { row_no: 1, external_order_id: 'P-1', outcome: 'CREATED', order_id: randomUUID(), error: null },
  { row_no: 2, external_order_id: 'P-1', outcome: 'REPLAYED', order_id: randomUUID(), error: null },
  {
    row_no: 3,
    external_order_id: null,
    outcome: 'REJECTED',
    order_id: null,
    error: {
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Dòng đơn hàng chưa hợp lệ',
      fields: [
        { field: 'orders[2].order.expected_cod_vnd', code: 'INVALID', message: 'Số nguyên' },
      ],
    },
  },
];

describe('FEAT-SRC-02 B3 stored ingestion history', () => {
  it('AC-SRC-02-12: the query takes page and page_size only and echoes no value', () => {
    assert.deepEqual(historyQuery({}), { page: 1, page_size: 20 });
    assert.deepEqual(historyQuery({ page: '3', page_size: '50' }), { page: 3, page_size: 50 });
    const bad = refused(() =>
      historyQuery({ page: ['1', '2'], page_size: '51', phone: '0901234567' })
    );
    assert.equal(bad.code, 'VALIDATION_ERROR');
    assert.deepEqual(bad.fields.map((f) => f.field).sort(), ['page', 'page_size', 'query']);
    assert.ok(!JSON.stringify(bad).includes('0901234567'));
    assert.equal(refused(() => historyQuery({ page: '0' })).code, 'VALIDATION_ERROR');
  });

  it('AC-SRC-02-12: every row is stored with counts and reads back without messages', async () => {
    const written: Record<string, unknown[]> = { batch: [], rows: [] };
    const tx = {
      orderIngestionBatch: { create: async (args: unknown) => written.batch.push(args) },
      orderIngestionBatchRow: { createMany: async (args: unknown) => written.rows.push(args) },
    };
    const batch_id = randomUUID();
    const merchant_id = randomUUID();
    const ingested_by = randomUUID();
    await storeOutcomes(
      tx as never,
      { batch_id, merchant_id, source_system: 'PANCAKE', channel: 'API', ingested_by },
      rows
    );
    const { data } = written.batch[0] as { data: Record<string, unknown> };
    assert.deepEqual(
      [data.row_count, data.created_count, data.replayed_count, data.rejected_count],
      [3, 1, 1, 1]
    );
    const stored = (written.rows[0] as { data: Record<string, unknown>[] }).data;
    assert.ok(stored.every((row) => row.batch_id === batch_id && row.merchant_id === merchant_id));
    assert.ok(!JSON.stringify(stored).includes('message'));
    const back = stored.map((row) => rowOutcome(row as never));
    assert.deepEqual(back[0], rows[0]);
    assert.deepEqual(back[2].error, {
      status: 400,
      code: 'VALIDATION_ERROR',
      fields: [{ field: 'orders[2].order.expected_cod_vnd', code: 'INVALID' }],
    });
  });

  it('AC-SRC-02-12: only a reader whose scope covers the whole shop reads every batch', () => {
    assert.equal(readsEveryBatch(scopes({})), true);
    assert.equal(readsEveryBatch(scopes({ warehouses: NONE, tenantWide: true })), true);
    assert.equal(readsEveryBatch(scopes({ warehouses: { all: false, ids: ['w'] } })), false);
    assert.equal(readsEveryBatch(scopes({ branches: NONE })), false);
  });

  it('AC-SRC-02-11: a scoped reader opens only their own batches; others are 404', async () => {
    const merchantId = randomUUID();
    const userId = randomUUID();
    const queries: Record<string, unknown>[] = [];
    const tx = {
      deviceSession: { findFirst: async () => null },
      user: {
        findFirst: async () => ({
          status: 'active',
          role: 'ORDER_OPERATOR',
          custom_role_id: null,
          store_scopes: ['*'],
          warehouse_scopes: [],
        }),
      },
      warehouse: { findMany: async () => [] },
      branch: { findMany: async () => [] },
      orderIngestionBatch: {
        findFirst: async (args: { where: Record<string, unknown> }) => {
          queries.push(args.where);
          return null;
        },
      },
    };
    const db = { extended: { $transaction: (run: (t: unknown) => unknown) => run(tx) } };
    const rbac = { getActorPermissions: async () => ['order:view'] };
    const service = new OrdersIngestHistoryService(
      db as unknown as PrismaService,
      rbac as unknown as RbacService
    );
    const actor = { userId, merchantId, role: 'ORDER_OPERATOR' } as unknown as ActorContext;
    const id = randomUUID();
    await assert.rejects(service.detail(actor, id, 'c'), (error: CanonicalApiException) => {
      assert.equal(error.getStatus(), 404);
      return true;
    });
    assert.deepEqual(queries[0], { merchant_id: merchantId, ingested_by: userId, id });
    await assert.rejects(service.detail(actor, 'not-a-uuid', 'c'));
    assert.equal(queries.length, 1);
  });
});
