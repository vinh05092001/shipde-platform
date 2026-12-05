import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { parseFileIngestBatch } from './ingest-file-input';
import { isValidRow, parseIngestBatch, type ValidRow } from './ingest-input';
import { decideRow, rememberCreated, type IngestContext } from './ingest-plan';
import { ORDER_CREATE, type OrderScopes } from './order-scope';
import { OrdersIngestService } from './orders.ingest.service';

const SHOP = '9b2f4c1e-5a6d-4e7f-8a9b-0c1d2e3f4a5b';
const USER = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const FILE = '2b3c4d5e-6f70-4a8b-9c0d-1e2f3a4b5c6d';
const SHA = 'a'.repeat(64);

const order = (code: string, cod = 300000) => ({
  source_order_code: code,
  warehouse_id: W1,
  recipient: { name: 'Nguyễn Văn A', phone: '0901234567' },
  address: { line1: '12 Lê Lợi', province: 'Hồ Chí Minh', district: 'Quận 1', ward: 'Bến Nghé' },
  items: [{ name: 'Áo thun', quantity: 2 }],
  parcels: [{ weight_gram: 500, declared_value_vnd: 250000 }],
  expected_cod_vnd: cod,
  fee_payer: 'RECIPIENT',
});
const fileBody = (orders: unknown[], raw_import_id: unknown = FILE) => ({
  source_system: 'PANCAKE',
  raw_import_id,
  orders,
});
const ALL: OrderScopes = {
  tenantWide: true,
  branches: { all: true, ids: [] },
  warehouses: { all: true, ids: [] },
};
const context = (fileRows: number[] = []): IngestContext => ({
  known: new Map(),
  warehouses: new Set([W1]),
  branches: new Set(),
  codes: new Set(),
  fileRows: new Set(fileRows),
});

const actor = { userId: USER, merchantId: SHOP, sessionId: USER, role: 'OWNER' } as ActorContext;

/** A transaction double: one SOURCE_ORDER file in SHOP, no earlier lineage; records every write. */
function service(file: { id: string; sha256: string } | null) {
  const writes: { lineage: unknown[]; audit: unknown[]; fileQuery: unknown[] } = {
    lineage: [],
    audit: [],
    fileQuery: [],
  };
  let n = 0;
  const tx = {
    rawSourceFile: {
      findFirst: async (args: { where: unknown }) => (writes.fileQuery.push(args.where), file),
    },
    user: { findFirst: async () => ({ store_scopes: [], warehouse_scopes: [] }) },
    orderIngestion: { findMany: async () => [] },
    orderIngestionBatch: { create: async () => ({}) },
    orderIngestionBatchRow: { createMany: async () => ({}) },
    warehouse: { findMany: async () => [{ id: W1 }] },
    branch: { findMany: async () => [] },
    order: {
      findMany: async () => [],
      create: async (args: { data: { ingestion: { create: unknown } } }) => {
        writes.lineage.push(args.data.ingestion.create);
        return { id: `00000000-0000-4000-8000-00000000000${++n}` };
      },
    },
    auditLog: { create: async (args: { data: unknown }) => writes.audit.push(args.data) },
  };
  const db = { extended: { $transaction: (run: (t: unknown) => unknown) => run(tx) } };
  const rbac = {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: actor,
      permSet: new Set([ORDER_CREATE]),
    }),
  };
  const svc = new OrdersIngestService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService
  );
  return { svc, writes };
}

describe('FEAT-SRC-02 A3 file ingestion', () => {
  it('AC-SRC-02-07: file rows carry their row number; bad or repeated numbers reject only that row', () => {
    const batch = parseFileIngestBatch(
      fileBody([
        { source_row: 1, external_order_id: 'F-1', order: order('C-1') },
        { source_row: 1, external_order_id: 'F-2', order: order('C-2') },
        { source_row: '3', external_order_id: 'F-3', order: order('C-3') },
        { source_row: 50001, external_order_id: 'F-4', order: order('C-4') },
        { source_row: 5, external_order_id: 'F-5', order: order('C-5'), 'a@b.vn': 1 },
      ])
    );
    assert.equal(batch.channel, 'FILE');
    assert.deepEqual(batch.file, { raw_source_file_id: FILE });
    assert.deepEqual(
      batch.rows.map((row) => [row.source_row, isValidRow(row) ? 'OK' : row.error.fields[0]?.code]),
      [
        [1, 'OK'],
        [1, 'DUPLICATE'],
        [null, 'INVALID'],
        [null, 'INVALID'],
        [5, 'UNKNOWN_FIELD'],
      ]
    );
    // The file key is allowed only on the file route, and the file id is required there.
    for (const body of [
      {
        source_system: 'PANCAKE',
        orders: [{ source_row: 1, external_order_id: 'F-1', order: {} }],
      },
      { ...fileBody([{}]), extra: 1 },
    ])
      assert.throws(
        () => parseFileIngestBatch(body),
        (e: unknown) => e instanceof CanonicalApiException && e.getStatus() === 400
      );
    assert.throws(
      () => parseIngestBatch(fileBody([{ external_order_id: 'F-1', order: order('C-1') }])),
      (e: unknown) => e instanceof CanonicalApiException && e.getStatus() === 400
    );
    // A value that cannot be an id goes on as null, to get the same 404 as a foreign file.
    assert.equal(parseFileIngestBatch(fileBody([{}], 'not-a-uuid')).file?.raw_source_file_id, null);
  });

  it('AC-SRC-02-07: a claimed file row never becomes a second order; a known id still replays', () => {
    const rows = parseFileIngestBatch(
      fileBody([
        { source_row: 7, external_order_id: 'F-7', order: order('C-7') },
        { source_row: 8, external_order_id: 'F-8', order: order('C-8') },
      ])
    ).rows.filter(isValidRow) as ValidRow[];
    const ctx = context([7]);
    const conflict = decideRow(ctx, ALL, rows[0]);
    assert.equal(conflict.kind === 'reject' && conflict.error.code, 'SOURCE_ROW_CONFLICT');
    assert.equal(conflict.kind === 'reject' && conflict.error.status, 409);
    const known = { ...rows[0], external_order_id: 'F-7' };
    ctx.known.set('F-7', {
      payload_hash: known.payload_hash,
      order_id: FILE,
      branch_id: null,
      warehouse_id: W1,
    });
    assert.deepEqual(decideRow(ctx, ALL, known), { kind: 'replay', order_id: FILE });
    assert.deepEqual(decideRow(ctx, ALL, rows[1]), { kind: 'create' });
    rememberCreated(ctx, rows[1], FILE);
    assert.ok(ctx.fileRows.has(8));
  });

  it('AC-SRC-02-07: lineage names the file, its checksum and the row; a missing file is 404', async () => {
    const ok = service({ id: FILE, sha256: SHA });
    const body = fileBody([
      { source_row: 3, external_order_id: 'F-3', order: order('C-3') },
      { source_row: 4, external_order_id: 'F-3', order: order('C-3') },
    ]);
    const res = await ok.svc.ingestFile(actor, body, 'cid');
    assert.deepEqual(ok.writes.fileQuery, [
      { id: FILE, merchant_id: SHOP, source_type: 'SOURCE_ORDER' },
    ]);
    assert.equal(res.data.raw_import_id, FILE);
    assert.deepEqual(
      res.data.rows.map((row) => [row.source_row, row.error?.code ?? row.outcome]),
      [
        [3, 'CREATED'],
        [4, 'REPLAYED'],
      ]
    );
    assert.equal(ok.writes.lineage.length, 1);
    assert.deepEqual(ok.writes.lineage[0], {
      ...(ok.writes.lineage[0] as object),
      channel: 'FILE',
      raw_source_file_id: FILE,
      raw_source_file_sha256: SHA,
      source_row: 3,
      row_no: 1,
    });
    const audit = JSON.stringify(ok.writes.audit);
    assert.ok(audit.includes(SHA) && !audit.includes('0901234567'));
    for (const id of [FILE, 'not-a-uuid']) {
      const missing = service(null);
      await assert.rejects(
        missing.svc.ingestFile(actor, fileBody(body.orders, id), 'cid'),
        (e: unknown) => e instanceof CanonicalApiException && e.code === 'RAW_IMPORT_NOT_FOUND'
      );
      assert.deepEqual([missing.writes.lineage, missing.writes.audit], [[], []]);
    }
  });

  it('AC-SRC-02-07: an API batch stays channel API with no file lineage', async () => {
    const api = service(null);
    const res = await api.svc.ingest(
      actor,
      { source_system: 'PANCAKE', orders: [{ external_order_id: 'A-1', order: order('A-1') }] },
      'cid'
    );
    assert.equal('raw_import_id' in res.data, false);
    assert.equal('source_row' in res.data.rows[0], false);
    const lineage = api.writes.lineage[0] as Record<string, unknown>;
    assert.equal(lineage.channel, 'API');
    assert.equal('raw_source_file_id' in lineage, false);
    assert.deepEqual(api.writes.fileQuery, []);
  });
});
