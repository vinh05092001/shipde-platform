import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { conditionInput } from './return-condition-input';
import { rewriteConditionPath } from './return-condition-path-guard';
import { hasNonIntegerNumber, nonIntegerField, parseScanJson } from './return-scan-body-parser';
import { ReturnConditionsService } from './return-conditions.service';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const W2 = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const R1 = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const R2 = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';
const R3 = '3c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f';
const CID = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c';
const USER = '9b2d3c4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const KEY = 'check-0001-offline-queue';
const actor = { userId: USER, merchantId: 'm1', role: 'WAREHOUSE' } as ActorContext;
const ANSWERS = { package: 'INTACT', seal: 'INTACT', item: 'MATCHES', damage: 'NONE' };
const CLEAN = { ...ANSWERS, received_quantity: 3 };

type Row = Record<string, any>;
const matches = (row: Row, where: Row) =>
  Object.entries(where).every(([k, v]) =>
    v && typeof v === 'object' && 'not' in v ? row[k] != null : row[k] === v
  );

/** An in-memory shop: one scanned receipt (R1), one foreign (R2), one unscanned (R3). */
function shop(warehouse_id: string | null = W1) {
  const shipments: Row[] = [
    { id: 's1', merchant_id: 'm1', order_id: 'o1', tracking_code: 'GHN123' },
    { id: 's2', merchant_id: 'm2', order_id: 'o2', tracking_code: 'GHN999' },
    { id: 's3', merchant_id: 'm1', order_id: 'o3', tracking_code: 'GHN456' },
  ].map((s) => ({ ...s, branch_id: null, warehouse_id }));
  const records: Row[] = [
    { id: R1, merchant_id: 'm1', shipment_id: 's1', received_at: new Date() },
    { id: R2, merchant_id: 'm2', shipment_id: 's2', received_at: new Date() },
    { id: R3, merchant_id: 'm1', shipment_id: 's3', received_at: null },
  ];
  const items: Row[] = [
    { merchant_id: 'm1', order_id: 'o1', quantity: 1 },
    { merchant_id: 'm1', order_id: 'o1', quantity: 2 },
  ];
  const checks: Row[] = [];
  const audits: Row[] = [];
  const tx = {
    user: { findFirst: async () => ({ store_scopes: [], warehouse_scopes: [W1] }) },
    warehouse: {
      findMany: async () => [
        { id: W1, code: 'WH-1' },
        { id: W2, code: 'WH-2' },
      ],
    },
    branch: { findMany: async () => [] },
    shipment: {
      count: async ({ where }: Row) => shipments.filter((s) => matches(s, where)).length,
    },
    orderItem: {
      aggregate: async ({ where }: Row) => {
        const hit = items.filter((i) => matches(i, where));
        const sum = hit.reduce((n, i) => n + i.quantity, 0);
        return { _sum: { quantity: hit.length ? sum : null }, _count: { _all: hit.length } };
      },
    },
    returnRecord: {
      findFirst: async ({ where }: Row) => {
        // PostgreSQL reads a uuid in any letter case.
        const r = records.find((x) => matches(x, { ...where, id: where.id.toLowerCase() }));
        return r ? { id: r.id, shipment: shipments.find((s) => s.id === r.shipment_id) } : null;
      },
    },
    returnConditionCheck: {
      findFirst: async ({ where }: Row) => checks.find((c) => matches(c, where)) ?? null,
      create: async ({ data }: Row) => {
        const taken = checks.some(
          (c) =>
            c.return_record_id === data.return_record_id ||
            (c.merchant_id === data.merchant_id && c.idempotency_key === data.idempotency_key)
        );
        if (taken)
          throw new Prisma.PrismaClientKnownRequestError('unique', {
            code: 'P2002',
            clientVersion: 'x',
          });
        const row = { id: `c${checks.length + 1}-0000-4000-8000-000000000000`, ...data };
        checks.push(row);
        return row;
      },
    },
    auditLog: { create: async ({ data }: Row) => audits.push(data) },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  return { shipments, items, checks, audits, tx, db: db as unknown as PrismaService };
}

function rbacWith(permissions = ['shipment:receive_return']) {
  return {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: { ...actor },
      permSet: new Set(permissions),
    }),
  } as unknown as RbacService;
}

/** Records a checklist of receipt R1 in the given shop with the default key. */
const recordIn = (s: ReturnType<typeof shop>, body: unknown, cid = CID) =>
  new ReturnConditionsService(s.db, rbacWith()).record(actor, R1, body, KEY, cid);

async function code(run: Promise<unknown>) {
  try {
    await run;
  } catch (e) {
    assert.ok(e instanceof CanonicalApiException);
    return [e.getStatus(), e.code, (e.getResponse() as Row).error.check_id];
  }
  return assert.fail('expected a canonical error');
}

describe('FEAT-RET-03 return condition checklist', () => {
  it('AC-RET-03-01: a clean checklist is recorded once against the receipt with server time and actor', async () => {
    const s = shop();
    const out = await recordIn(s, CLEAN);
    assert.deepEqual(
      { ...out.data, checked_at: typeof out.data.checked_at },
      {
        id: s.checks[0].id,
        receipt_id: R1,
        shipment_id: 's1',
        waybill: 'GHN123',
        package: 'INTACT',
        seal: 'INTACT',
        item: 'MATCHES',
        damage: 'NONE',
        quantity: { received: 3, expected: 3, result: 'MATCH' },
        outcome: 'OK',
        issues: [],
        checked_at: 'string',
        checked_by: USER,
      }
    );
    assert.deepEqual(s.audits[0].new_value, {
      return_record_id: R1,
      outcome: 'OK',
      correlation_id: CID,
    });
    // A non-UUID client correlation id never reaches the audit row.
    const other = shop();
    await recordIn(other, CLEAN, '0901234567');
    assert.deepEqual(other.audits[0].new_value, { return_record_id: R1, outcome: 'OK' });
  });

  it('AC-RET-03-02: every unclean answer is an issue; a missing seal and an unknown count are not', async () => {
    const issues = async (body: Row, setup?: (s: ReturnType<typeof shop>) => void) => {
      const s = shop();
      setup?.(s);
      const { data } = await recordIn(s, body);
      return [data.outcome, data.quantity.result, data.issues];
    };
    const bad = {
      package: 'DAMAGED',
      seal: 'BROKEN',
      item: 'WRONG_ITEM',
      received_quantity: 2,
      damage: 'MINOR',
    };
    assert.deepEqual(await issues(bad), [
      'ISSUE',
      'SHORT',
      ['PACKAGE_DAMAGED', 'SEAL_BROKEN', 'WRONG_ITEM', 'QUANTITY_SHORT', 'GOODS_DAMAGED'],
    ]);
    assert.deepEqual(await issues({ ...CLEAN, item: 'EMPTY', received_quantity: 0 }), [
      'ISSUE',
      'SHORT',
      ['EMPTY_PARCEL', 'QUANTITY_SHORT'],
    ]);
    assert.deepEqual(await issues({ ...CLEAN, received_quantity: 4 }), [
      'ISSUE',
      'OVER',
      ['QUANTITY_OVER'],
    ]);
    assert.deepEqual(await issues({ ...CLEAN, seal: 'NONE' }), ['OK', 'MATCH', []]);
    // A split order (two parcels) or an order without items gives no expectation.
    const split = (s: ReturnType<typeof shop>) => s.shipments.push({ ...s.shipments[0], id: 's9' });
    assert.deepEqual(await issues(CLEAN, split), ['OK', 'UNVERIFIED', []]);
    assert.deepEqual(await issues(CLEAN, (s) => (s.items.length = 0)), ['OK', 'UNVERIFIED', []]);
  });

  it('AC-RET-03-03: one checklist per receipt; the same key replays, a raced second write refuses', async () => {
    const s = shop();
    const svc = new ReturnConditionsService(s.db, rbacWith());
    const first = await svc.record(actor, R1, CLEAN, KEY, CID);
    assert.deepEqual((await svc.record(actor, R1, CLEAN, KEY, CID)).data, first.data);
    // D4: another spelling of the same receipt id is the same receipt, so it replays too.
    const upper = await svc.record(actor, R1.toUpperCase(), CLEAN, KEY, CID);
    assert.deepEqual(upper.data, first.data);
    assert.deepEqual(await code(svc.record(actor, R1, CLEAN, `${KEY}-2`, CID)), [
      409,
      'CONDITION_ALREADY_RECORDED',
      first.data.id,
    ]);
    assert.deepEqual(await code(svc.record(actor, R1, { ...CLEAN, damage: 'MAJOR' }, KEY, CID)), [
      409,
      'IDEMPOTENCY_CONFLICT',
      undefined,
    ]);
    assert.equal(s.checks.length, 1);
    assert.equal(s.audits.length, 1);
    const raced = shop();
    const create = raced.tx.returnConditionCheck.create;
    let once = false;
    raced.tx.returnConditionCheck.create = async (args: Row) => {
      if (!once) {
        once = true;
        // Another device's checklist commits between this snapshot's read and its write.
        raced.checks.push({
          id: W2,
          merchant_id: 'm1',
          return_record_id: R1,
          idempotency_key: 'k',
        });
      }
      return create(args);
    };
    assert.deepEqual(
      await code(
        new ReturnConditionsService(raced.db, rbacWith()).record(actor, R1, CLEAN, KEY, CID)
      ),
      [409, 'CONDITION_ALREADY_RECORDED', W2]
    );
  });

  it('AC-RET-03-04: only a scanned receipt of the shop, in write scope, can be checked', async () => {
    const run = (id: string, s = shop(), rbac = rbacWith()) =>
      code(new ReturnConditionsService(s.db, rbac).record(actor, id, CLEAN, KEY, CID));
    for (const id of [R2, R3, 'not-a-uuid', 'invalid'])
      assert.deepEqual(await run(id), [404, 'RESOURCE_NOT_FOUND', undefined]);
    assert.deepEqual(await run(R1, shop(W2)), [404, 'RESOURCE_NOT_FOUND', undefined]);
    const wide = rbacWith(['shipment:receive_return', 'search:tenant_wide']);
    assert.deepEqual(await run(R1, shop(W2), wide), [403, 'SCOPE_FORBIDDEN', undefined]);
    assert.deepEqual(await run(R1, shop(), rbacWith(['order:view'])), [
      403,
      'FORBIDDEN',
      undefined,
    ]);
  });

  it('AC-RET-03-05: strict answers, integer counts and canonical paths, no value echoed', async () => {
    const fields = (body: unknown) => {
      try {
        conditionInput(body);
      } catch (e) {
        return ((e as CanonicalApiException).fields ?? [])
          .map((f) => `${f.field}:${f.code}`)
          .sort();
      }
      return [];
    };
    assert.deepEqual(fields({ ...CLEAN, seal: 'intact', note: 'x' }), [
      'note:UNKNOWN_FIELD',
      'seal:INVALID',
    ]);
    assert.deepEqual(fields({ ...CLEAN, received_quantity: '3' }), ['received_quantity:INVALID']);
    assert.deepEqual(fields({ ...CLEAN, received_quantity: 100_000 }), [
      'received_quantity:INVALID',
    ]);
    assert.deepEqual(fields({ ...CLEAN, item: 'EMPTY' }), ['received_quantity:INCONSISTENT']);
    assert.deepEqual(fields({ ...CLEAN, received_quantity: 0 }), [
      'received_quantity:INCONSISTENT',
    ]);
    assert.deepEqual(fields([]), ['body:INVALID']);
    assert.ok(!JSON.stringify(fields({ ...CLEAN, package: '0901234567' })).includes('0901234567'));
    // JSON.parse would turn 3.0 and 3e0 into 3: the literal text is noted by the reader, which
    // still passes the body on (the guards answer first), naming the field holding the literal.
    const qty = (n: string) => `{"package":"INTACT","received_quantity":${n},"damage":"NONE"}`;
    for (const [text, field] of [
      [qty('3.0'), 'received_quantity'],
      [qty('3e0'), 'received_quantity'],
      ['{"a":"x","b":{"c":[1,2.5]}}', 'b'],
      ['[1,-0.5]', 'body'],
    ]) {
      assert.equal(nonIntegerField(text), field);
      assert.deepEqual(parseScanJson(Buffer.from(text)), {
        ok: true,
        value: JSON.parse(text),
        nonIntegerField: field,
      });
    }
    // The route raises it after its guards as NOT_INTEGER, though the parsed 3 alone would pass.
    assert.deepEqual(conditionInput(CLEAN, null), CLEAN);
    assert.throws(
      () => conditionInput(CLEAN, 'received_quantity'),
      (e: unknown) =>
        e instanceof CanonicalApiException &&
        JSON.stringify(e.fields?.map((f) => [f.field, f.code])) ===
          '[["received_quantity","NOT_INTEGER"]]'
    );
    assert.equal(hasNonIntegerNumber('{"a":true,"b":false,"c":-3,"d":"1.5e\\"2.0"}'), false);
    assert.equal(
      rewriteConditionPath('/api/v1/returns/scans/%FF/condition'),
      '/api/v1/returns/scans/invalid/condition'
    );
    assert.equal(
      rewriteConditionPath(`/api/v1/returns/scans/${R1}/condition`),
      `/api/v1/returns/scans/${R1}/condition`
    );
    await assert.rejects(
      new ReturnConditionsService(shop().db, rbacWith()).record(actor, R1, CLEAN, 'short', CID),
      (e: unknown) =>
        e instanceof CanonicalApiException && e.fields?.[0].field === 'Idempotency-Key'
    );
  });
});
