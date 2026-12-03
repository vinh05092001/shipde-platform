import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { applyBodyParsers } from '../body-parsers';
import { hasBody, rewriteEvidencePath } from './claim-evidence-guards';
import { checklistView, type EvidenceRows } from './claim-evidence-view';
import { ClaimEvidenceService } from './claim-evidence.service';

const SHOP = '1a1a1a1a-1a1a-4a1a-8a1a-1a1a1a1a1a1a';
const OTHER = '1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f';
const USER = '1b1b1b1b-1b1b-4b1b-8b1b-1b1b1b1b1b1b';
const CLAIM = '1c1c1c1c-1c1c-4c1c-8c1c-1c1c1c1c1c1c';
const SHIPMENT = '1d1d1d1d-1d1d-4d1d-8d1d-1d1d1d1d1d1d';
const WH_A = '1e1e1e1e-1e1e-4e1e-8e1e-1e1e1e1e1e1e';
const WH_B = '2e2e2e2e-2e2e-4e2e-8e2e-2e2e2e2e2e2e';
const NOW = new Date('2026-12-03T10:00:00Z');
const at = (h: number) => new Date(NOW.getTime() - h * 3600 * 1000);
const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const claimRow = {
  id: CLAIM,
  shipment_id: SHIPMENT,
  claim_type: 'DAMAGED',
  status: 'DRAFT' as const,
};
const none: EvidenceRows = {
  returnRecord: null,
  attachments: [],
  deliveredEvents: [],
  statementRows: [],
};

test('AC-CLM-02-01 the checklist lists the seven codes in policy order and maps each source', () => {
  const view = checklistView(claimRow, {
    returnRecord: { id: uuid(1), photos: 2, recorded_at: at(5) },
    attachments: [{ id: uuid(2), created_at: at(1) }],
    deliveredEvents: [{ id: uuid(3), occurred_at: at(40) }],
    statementRows: [{ id: uuid(4), recorded_at: at(2) }],
  });
  assert.deepEqual(
    view.items.map((i) => [i.code, i.available]),
    [
      ['PACKING_PHOTO', false],
      ['PACKING_VIDEO', false],
      ['INVOICE', false],
      ['DELIVERY_PROOF', true],
      ['RETURN_RECEIPT_PHOTO', true],
      ['CARRIER_STATEMENT', true],
      ['CORRESPONDENCE', false],
    ]
  );
  assert.equal(view.available_count, 3);
  assert.deepEqual(view.items[4].sources, [
    { kind: 'RETURN_ATTACHMENT', ref_id: uuid(2), recorded_at: at(1).toISOString() },
    { kind: 'RETURN_RECORD', ref_id: uuid(1), recorded_at: at(5).toISOString() },
  ]);
  assert.equal(view.items[3].sources[0].kind, 'TRACKING_EVENT');
  assert.equal(view.items[5].sources[0].kind, 'CARRIER_STATEMENT_ROW');
  assert.equal(view.claim_status, 'DRAFT');
});

test('AC-CLM-02-02 nothing stored, or a return record without photos, is never available', () => {
  for (const rows of [
    none,
    { ...none, returnRecord: { id: uuid(1), photos: 0, recorded_at: at(1) } },
  ]) {
    const view = checklistView(claimRow, rows);
    assert.equal(view.available_count, 0);
    for (const item of view.items) {
      assert.equal(item.available, false);
      assert.deepEqual(item.sources, []);
      assert.equal(item.truncated, false);
    }
  }
});

test('AC-CLM-02-03 at most 20 sources per code, newest first, and the cut is reported', () => {
  const attachments = Array.from({ length: 21 }, (_, n) => ({ id: uuid(n), created_at: at(n) }));
  const item = checklistView(claimRow, { ...none, attachments }).items[4];
  assert.equal(item.sources.length, 20);
  assert.equal(item.truncated, true);
  assert.equal(item.sources[0].ref_id, uuid(0));
  assert.equal(item.sources[19].ref_id, uuid(19));
});

type Where = Record<string, unknown>;

/** One shop: an ACCOUNTANT granted WH_A only; the claim's shipment is stored at `wh`. */
function fixture(wh: string, permissions = ['claim:verify_submit'], shipmentShop = SHOP) {
  const wheres: Record<string, Where[]> = {};
  const log = (model: string, where: Where) => (wheres[model] ??= []).push(where);
  const userRow = {
    role: 'ACCOUNTANT',
    custom_role_id: null,
    merchant_id: SHOP,
    status: 'active',
    store_scopes: ['*'],
    warehouse_scopes: [WH_A],
  };
  // readActorPermissions reads the user by id and compares its shop; the scope reads filter by shop.
  const user = async ({ where }: { where: Where }) => {
    log('user', where);
    return where.merchant_id === SHOP ? userRow : null;
  };
  const rows = [
    { id: WH_A, code: 'HN-01' },
    { id: WH_B, code: 'HCM-01' },
  ];
  const findMany = async ({ where }: { where: { OR: Array<Record<string, { in: string[] }>> } }) =>
    rows.filter((row) =>
      where.OR.some((c) => c.id?.in.includes(row.id) || c.code?.in.includes(row.code))
    );
  const listed =
    (model: string, result: unknown[]) =>
    async ({ where }: { where: Where }) => {
      log(model, where);
      return result;
    };
  const tx = {
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        expires_at: new Date(Date.now() + 86_400_000),
        last_active_at: new Date(),
      }),
    },
    user: { findUnique: async () => userRow, findFirst: user },
    warehouse: { findMany },
    branch: { findMany },
    claim: {
      findFirst: async ({ where }: { where: Where }) => {
        log('claim', where);
        return where.id === CLAIM && where.merchant_id === SHOP
          ? {
              ...claimRow,
              discrepancy_id: null,
              branch_id: null,
              warehouse_id: null,
              shipment: {
                id: SHIPMENT,
                merchant_id: shipmentShop,
                branch_id: null,
                warehouse_id: wh,
              },
            }
          : null;
      },
    },
    returnRecord: {
      findFirst: async ({ where }: { where: Where }) => (log('returnRecord', where), null),
    },
    shipmentEvent: { findMany: listed('shipmentEvent', [{ id: uuid(9), occurred_at: at(3) }]) },
    statementRow: { findMany: listed('statementRow', []) },
    $queryRaw: async () => [{ now: NOW }],
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const rbac = { getActorPermissions: async () => permissions };
  const service = new ClaimEvidenceService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, role: 'ACCOUNTANT', sessionId: 's1' };
  return { service, actor, wheres };
}

async function status(run: Promise<unknown>) {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return err.getStatus();
  }
  return 200;
}

test('AC-CLM-02-04 a granted warehouse reads its claim; every read is pinned to the shop', async () => {
  const f = fixture('HN-01');
  const { view, evaluated_at } = await f.service.read(f.actor, CLAIM.toUpperCase());
  assert.equal(view.items[3].available, true);
  assert.equal(evaluated_at, NOW.toISOString());
  for (const model of ['user', 'claim', 'returnRecord'])
    for (const where of f.wheres[model]) assert.equal(where.merchant_id, SHOP, model);
  assert.deepEqual(f.wheres.shipmentEvent[0].shipment, { merchant_id: SHOP });
  assert.deepEqual(f.wheres.statementRow[0].statement, { merchant_id: SHOP });
});

test('AC-CLM-02-04 another warehouse, a foreign shipment, unknown or malformed id: same 404', async () => {
  for (const [wh, id, shop] of [
    [WH_B, CLAIM, SHOP],
    [WH_A, CLAIM, OTHER],
    [WH_A, WH_B, SHOP],
    [WH_A, 'invalid', SHOP],
  ]) {
    const f = fixture(wh, undefined, shop);
    assert.equal(await status(f.service.read(f.actor, id)), 404);
    assert.equal(f.wheres.returnRecord, undefined, 'no evidence read after a denial');
  }
});

test('AC-CLM-02-05 a role without claim:verify_submit is refused before the claim is read', async () => {
  const f = fixture(WH_A, ['order:view', 'shipment:track_exceptions']);
  assert.equal(await status(f.service.read(f.actor, CLAIM)), 403);
  assert.equal(f.wheres.claim, undefined);
});

test('AC-CLM-02-06 an undecodable id is rewritten before the routes and a GET body is refused', () => {
  const chain: unknown[][] = [];
  applyBodyParsers(
    { use: (...a: unknown[]) => void chain.push(a), useBodyParser: () => 0 } as never,
    1024
  );
  const names = chain.map((a) => (a[0] as { name?: string }).name);
  assert.ok(names.indexOf('claimEvidencePathGuard') < names.indexOf('claimEvidenceBodyGuard'));
  assert.ok(names.indexOf('claimEvidencePathGuard') >= 0);
  assert.equal(
    rewriteEvidencePath('/api/v1/claims/%FF/evidence?x=1'),
    '/api/v1/claims/invalid/evidence?x=1'
  );
  assert.equal(
    rewriteEvidencePath('http://h/API/V1/Claims/%E0%A4%A/Evidence/'),
    'http://h/API/V1/Claims/invalid/Evidence/'
  );
  for (const url of [
    `/api/v1/claims/${CLAIM}/evidence`,
    '/api/v1/claims/%FF',
    '/api/v1/claims/deadline',
  ])
    assert.equal(rewriteEvidencePath(url), url);
  assert.equal(hasBody({}), false);
  for (const length of ['0', '00']) assert.equal(hasBody({ 'content-length': length }), false);
  for (const length of ['1', '-0', '0x0', 'abc'])
    assert.equal(hasBody({ 'content-length': length }), true, length);
  assert.equal(hasBody({ 'transfer-encoding': 'chunked' }), true);
});
