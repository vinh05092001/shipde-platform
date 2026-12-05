import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { isValidRow, parseIngestBatch, type ValidRow } from './ingest-input';
import { decideRow, rememberCreated, type IngestContext } from './ingest-plan';
import type { OrderScopes } from './order-scope';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const W2 = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const ORDER = '3a4b5c6d-7e8f-4a0b-9c1d-2e3f4a5b6c7d';

const order = (code = 'PCK-1', ward = 'Bến Nghé', warehouse_id = W1) => ({
  source_order_code: code,
  warehouse_id,
  recipient: { name: 'Nguyễn Văn A', phone: '0901234567' },
  address: { line1: '12 Lê Lợi', province: 'Hồ Chí Minh', district: 'Quận 1', ward },
  items: [{ name: 'Áo thun', quantity: 2 }],
  parcels: [{ weight_gram: 500, declared_value_vnd: 250000 }],
  expected_cod_vnd: 300000,
  fee_payer: 'RECIPIENT',
});

const scoped = (warehouses: string[]): OrderScopes => ({
  tenantWide: false,
  branches: { all: true, ids: [] },
  warehouses: { all: false, ids: warehouses },
});

const context = (): IngestContext => ({
  known: new Map(),
  warehouses: new Set([W1, W2]),
  branches: new Set(),
  codes: new Set(),
  fileRows: new Set(),
});

function validRows(orders: unknown[]): ValidRow[] {
  const rows = parseIngestBatch({ source_system: 'PANCAKE', orders }).rows;
  return rows.filter(isValidRow);
}

describe('FEAT-SRC-02 order ingestion', () => {
  it('AC-SRC-02-03: a malformed envelope rejects the request; a malformed row rejects only itself', () => {
    for (const body of [
      { source_system: 'MANUAL', orders: [{}] },
      { source_system: 'PANCAKE', orders: [] },
      { source_system: 'PANCAKE', orders: Array(101).fill({}) },
      { source_system: 'PANCAKE', orders: [{}], tenant_id: W1 },
    ]) {
      assert.throws(
        () => parseIngestBatch(body),
        (e: unknown) => e instanceof CanonicalApiException && e.code === 'VALIDATION_ERROR'
      );
    }
    const { rows } = parseIngestBatch({
      source_system: 'PANCAKE',
      orders: [
        { external_order_id: 'P-1', order: order() },
        { external_order_id: ' P-2', order: { ...order(), expected_cod_vnd: 1.5 } },
        { external_order_id: 42, order: null, 'a@b.vn': true },
        { external_order_id: 'P-4', order: { ...order('PCK-4', 'Bến\u0000Nghé'), 'a@b.vn': 1 } },
      ],
    });
    assert.deepEqual(
      rows.map((row) => (isValidRow(row) ? 'ok' : row.error.fields.map((f) => f.field).sort())),
      [
        'ok',
        ['orders[1].external_order_id', 'orders[1].order.expected_cod_vnd'],
        ['orders[2]', 'orders[2].external_order_id', 'orders[2].order'],
        ['orders[3].order', 'orders[3].order.address.ward'],
      ]
    );
    assert.equal(JSON.stringify(rows).includes('a@b.vn'), false);
  });

  it('AC-SRC-02-02: the payload hash ignores key order and Unicode form, not content', () => {
    const composed = order('PCK-1', 'Bến Nghé'.normalize('NFC'));
    const decomposed = order('PCK-1', 'Bến Nghé'.normalize('NFD'));
    const reordered = Object.fromEntries(Object.entries(composed).reverse());
    const [a, b, c, d] = validRows([
      { external_order_id: 'P-1', order: composed },
      { order: decomposed, external_order_id: 'P-1' },
      { external_order_id: 'P-1', order: reordered },
      { external_order_id: 'P-1', order: { ...composed, expected_cod_vnd: 300001 } },
    ]);
    assert.equal(a.payload_hash, b.payload_hash);
    assert.equal(a.payload_hash, c.payload_hash);
    assert.notEqual(a.payload_hash, d.payload_hash);
  });

  it('AC-SRC-02-02: a known id replays on the same payload and conflicts on another', () => {
    const [same, changed] = validRows([
      { external_order_id: 'P-1', order: order() },
      { external_order_id: 'P-1', order: order('PCK-1', 'Phường 2') },
    ]);
    const ctx = context();
    ctx.known.set('P-1', {
      payload_hash: same.payload_hash,
      order_id: ORDER,
      branch_id: null,
      warehouse_id: W1,
    });
    assert.deepEqual(decideRow(ctx, scoped([W1]), same), { kind: 'replay', order_id: ORDER });
    const conflict = decideRow(ctx, scoped([W1]), changed);
    assert.equal(conflict.kind === 'reject' && conflict.error.code, 'IDEMPOTENCY_CONFLICT');
    assert.equal(conflict.kind === 'reject' && conflict.error.status, 409);
    // The stored order's warehouse decides, so a user without it learns nothing from a replay.
    const hidden = decideRow(ctx, scoped([W2]), same);
    assert.equal(hidden.kind === 'reject' && hidden.error.code, 'SCOPE_FORBIDDEN');
  });

  it('AC-SRC-02-04: scope, origin and code are decided per row; earlier rows of the batch count', () => {
    const [first, again, sameCode, outOfScope, unknownWarehouse] = validRows([
      { external_order_id: 'P-1', order: order('PCK-1') },
      { external_order_id: 'P-1', order: order('PCK-1') },
      { external_order_id: 'P-2', order: order('PCK-1') },
      { external_order_id: 'P-3', order: order('PCK-3', 'Bến Nghé', W2) },
      { external_order_id: 'P-4', order: order('PCK-4', 'Bến Nghé', ORDER) },
    ]);
    const ctx = context();
    const scopes = scoped([W1]);
    assert.deepEqual(decideRow(ctx, scopes, first), { kind: 'create' });
    rememberCreated(ctx, first, ORDER);
    assert.deepEqual(decideRow(ctx, scopes, again), { kind: 'replay', order_id: ORDER });
    const codes = [sameCode, outOfScope, unknownWarehouse].map((row) => {
      const decision = decideRow(ctx, scopes, row);
      return decision.kind === 'reject' ? decision.error.code : decision.kind;
    });
    assert.deepEqual(codes, ['DUPLICATE_ORDER_CODE', 'SCOPE_FORBIDDEN', 'VALIDATION_ERROR']);
    // Empty scope reaches nothing.
    assert.equal(decideRow(context(), scoped([]), first).kind, 'reject');
  });
});
