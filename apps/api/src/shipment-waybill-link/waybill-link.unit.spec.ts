import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { waybillLinkInput } from './waybill-link-input';
import { isWaybillLinkTarget, jsonProblem, rewriteWaybillLinkPath } from './waybill-link-transport';
import { WaybillLinkService } from './waybill-link.service';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const DRAFT = '9b2d3c4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const ORDER = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const ACCOUNT = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c';
const CID = '5a4b3c2d-1e0f-4a9b-8c7d-6e5f4a3b2c1d';
const valid = {
  version: 2,
  carrier_account_id: ACCOUNT,
  waybill_code: 'ghn-123.a_9',
  source: 'CARRIER_PORTAL',
};

function failure(run: () => unknown): CanonicalApiException {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    return error;
  }
  return assert.fail('expected a CanonicalApiException');
}

describe('FEAT-SHP-04 waybill link input (AC-SHP-04-03)', () => {
  it('normalises the waybill upper-case and the account id lower-case', () => {
    const input = waybillLinkInput({ ...valid, carrier_account_id: ACCOUNT.toUpperCase() });
    assert.deepEqual(input, { ...valid, waybill_code: 'GHN-123.A_9' });
  });

  it('lists every invalid field and never echoes an odd key', () => {
    const error = failure(() =>
      waybillLinkInput({
        version: 1.5,
        carrier_account_id: 'acc-1',
        waybill_code: ' GHN123',
        source: 'API',
        extra: true,
        'drop table': 1,
      })
    );
    assert.equal(error.code, 'VALIDATION_ERROR');
    const fields = (error.fields ?? []).map((f) => f.field).sort();
    assert.deepEqual(fields, [
      'body',
      'carrier_account_id',
      'extra',
      'source',
      'version',
      'waybill_code',
    ]);
    for (const code of [7, 'x'.repeat(65), '', 'GHN 123', 'ĐH123'])
      assert.ok(failure(() => waybillLinkInput({ ...valid, waybill_code: code })).fields?.length);
    assert.equal(failure(() => waybillLinkInput([])).fields?.[0].field, 'body');
  });
});

describe('FEAT-SHP-04 waybill link transport (AC-SHP-04-03, AC-SHP-04-05)', () => {
  it('refuses a repeated key and an integer hidden in a fraction or exponent', () => {
    assert.equal(jsonProblem('{"waybill_code":"A","waybill_code":"B"}'), 'duplicate_key');
    assert.equal(jsonProblem('{"version":1.0000000000000001}'), 'non_integer_number');
    assert.equal(jsonProblem('{"version":1e0}'), 'non_integer_number');
    assert.equal(jsonProblem('{"version":1.5,"a":{"k":1},"b":{"k":"\\"k\\""}}'), null);
    assert.equal(jsonProblem('[{"a":1},{"a":2}]'), null);
  });

  it('turns an undecodable draft id into the canonical unknown id', () => {
    assert.equal(
      rewriteWaybillLinkPath('/api/v1/shipment-drafts/%FF/waybill-link?x=1'),
      '/api/v1/shipment-drafts/invalid/waybill-link?x=1'
    );
    const ok = `/api/v1/shipment-drafts/${DRAFT}/waybill-link`;
    assert.equal(rewriteWaybillLinkPath(ok), ok);
    assert.equal(isWaybillLinkTarget(`${ok}/`), true);
    assert.equal(isWaybillLinkTarget(`/api/v1/shipment-drafts/${DRAFT}`), false);
    assert.equal(isWaybillLinkTarget(`/api/v1/shipment-drafts?u=/x/waybill-link`), false);
  });
});

type Writes = {
  claims: unknown[];
  shipments: any[];
  links: any[];
  audits: any[];
  orders: unknown[];
};

/** An Owner session over one draft at version 2 whose order ships from W1. */
function harness(
  opts: { link?: object; status?: string; account?: boolean; taken?: boolean } = {}
) {
  const writes: Writes = { claims: [], shipments: [], links: [], audits: [], orders: [] };
  const tx = {
    user: {
      findFirst: async () => ({
        role: 'OWNER',
        custom_role_id: null,
        store_scopes: [],
        warehouse_scopes: [],
        carrier_account_scopes: [],
      }),
    },
    warehouse: { findMany: async () => [{ id: W1, code: 'WH-1' }] },
    branch: { findMany: async () => [] },
    shipmentDraft: {
      findFirst: async () => ({
        id: DRAFT,
        merchant_id: 'm1',
        order_id: ORDER,
        status: opts.status ?? 'DRAFT',
        version: 2,
        order: { order_code: 'SO-1', branch_id: null, warehouse_id: 'WH-1' },
        waybill_link: opts.link ?? null,
      }),
      updateMany: async (args: unknown) => (writes.claims.push(args), { count: 1 }),
    },
    carrierAccount: {
      findFirst: async () => (opts.account === false ? null : { id: ACCOUNT, carrier_code: 'GHN' }),
    },
    shipment: {
      findFirst: async () => (opts.taken ? { id: 'other' } : null),
      create: async (args: any) => (writes.shipments.push(args.data), { id: 'shp-1' }),
    },
    shipmentDraftVersion: {
      findFirst: async () => ({
        weight_gram: 800,
        length_cm: 20,
        width_cm: 10,
        height_cm: 5,
        declared_value_vnd: 250000n,
        cod_vnd: 300000n,
        fee_payer: 'SHOP',
        note: 'secret note',
      }),
    },
    shipmentWaybillLink: {
      create: async (args: any) => {
        writes.links.push(args.data);
        return { ...args.data, linked_at: new Date('2026-12-03T10:00:00Z') };
      },
    },
    auditLog: { create: async (args: any) => writes.audits.push(args.data) },
    order: { updateMany: async (args: unknown) => (writes.orders.push(args), { count: 1 }) },
  };
  const db = {
    extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) },
  } as unknown as PrismaService;
  const rbac = {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: { userId: 'u1', merchantId: 'm1', role: 'OWNER' },
      permSet: new Set(['shipment:create_update']),
    }),
  } as unknown as RbacService;
  const actor = { userId: 'u1', merchantId: 'm1', role: 'OWNER' } as ActorContext;
  const service = new WaybillLinkService(db, rbac);
  return {
    writes,
    run: (body: object = valid, cid = CID) => service.link(actor, DRAFT, body, cid),
  };
}

async function conflictCode(promise: Promise<unknown>) {
  const error = await promise.then(
    () => assert.fail('expected a refusal'),
    (e: unknown) => e
  );
  assert.ok(error instanceof CanonicalApiException);
  return { status: error.getStatus(), code: error.code, extra: error.extra };
}

describe('FEAT-SHP-04 waybill link service', () => {
  it('AC-SHP-04-01: claims the draft, records the shipment and link, and audits without content', async () => {
    const { writes, run } = harness();
    const outcome = await run();
    assert.equal(outcome.status, 201);
    assert.equal(outcome.body.data.waybill_code, 'GHN-123.A_9');
    assert.equal(outcome.body.data.status, 'CREATED');
    assert.equal(outcome.body.data.carrier_code, 'GHN');
    assert.deepEqual(writes.claims, [
      {
        where: { id: DRAFT, merchant_id: 'm1', version: 2, status: 'DRAFT' },
        data: {
          status: 'CREATED',
          updated_by: 'u1',
          updated_at: (writes.claims[0] as any).data.updated_at,
        },
      },
    ]);
    const [shipment] = writes.shipments;
    assert.equal(shipment.tracking_code, 'GHN-123.A_9');
    assert.equal(shipment.warehouse_id, 'WH-1');
    assert.equal(shipment.cod_amount, 300000n);
    assert.equal(shipment.declared_weight_g, 800);
    assert.equal(writes.links[0].source, 'CARRIER_PORTAL');
    const [audit] = writes.audits;
    assert.equal(audit.action, 'SHIPMENT_WAYBILL_LINK');
    assert.equal(audit.entity_id, 'shp-1');
    assert.equal(audit.new_value.correlation_id, CID);
    assert.ok(!JSON.stringify(audit).includes('secret note'));
  });

  it('AC-SHP-04-01: keeps a non-UUID correlation id out of the audit row', async () => {
    const { writes, run } = harness();
    await run(valid, '0901234567');
    assert.equal('correlation_id' in writes.audits[0].new_value, false);
  });

  it('AC-SHP-04-02: replays the same link and refuses any other', async () => {
    const link = {
      draft_id: DRAFT,
      shipment_id: 'shp-1',
      draft_version: 2,
      carrier_account_id: ACCOUNT,
      waybill_code: 'GHN-123.A_9',
      source: 'CARRIER_PORTAL',
      linked_by: 'u1',
      linked_at: new Date(),
      shipment: { carrier_code: 'GHN' },
    };
    const same = harness({ link, status: 'CREATED' });
    const replay = await same.run();
    assert.equal(replay.status, 200);
    assert.equal(same.writes.shipments.length + same.writes.audits.length, 0);
    const other = harness({ link, status: 'CREATED' });
    const refused = await conflictCode(other.run({ ...valid, waybill_code: 'GHN-999' }));
    assert.equal(refused.code, 'SHIPMENT_ALREADY_LINKED');
  });

  it('FEAT-SHP-06 D13: a linked waybill clears the order synced status, locking its row', async () => {
    const { writes, run } = harness();
    await run();
    assert.deepEqual(writes.orders, [
      {
        where: { id: ORDER, merchant_id: 'm1' },
        data: { shipping_status: null, shipping_status_at: null },
      },
    ]);
  });

  it('AC-SHP-04-02: refuses a stale version, a used waybill and a non-draft', async () => {
    const stale = await conflictCode(harness().run({ ...valid, version: 1 }));
    assert.deepEqual(
      [stale.status, stale.code, stale.extra],
      [409, 'VERSION_CONFLICT', { current_version: 2 }]
    );
    const taken = harness({ taken: true });
    assert.equal((await conflictCode(taken.run())).code, 'WAYBILL_ALREADY_LINKED');
    assert.equal(taken.writes.claims.length, 0);
    const sent = await conflictCode(harness({ status: 'CREATING' }).run());
    assert.equal(sent.code, 'SHIPMENT_NOT_EDITABLE');
  });

  it('FEAT-SHP-01 D12(d): a discarded draft cannot be linked and nothing is written', async () => {
    const discarded = harness({ status: 'DISCARDED' });
    const refused = await conflictCode(discarded.run());
    assert.deepEqual([refused.status, refused.code], [409, 'SHIPMENT_NOT_EDITABLE']);
    const { claims, shipments, links, audits } = discarded.writes;
    assert.equal(claims.length + shipments.length + links.length + audits.length, 0);
  });

  it('AC-SHP-04-04: an account outside the grants or warehouse is one 400 and writes nothing', async () => {
    const { writes, run } = harness({ account: false });
    const refused = await conflictCode(run());
    assert.deepEqual([refused.status, refused.code], [400, 'VALIDATION_ERROR']);
    assert.equal(writes.claims.length + writes.shipments.length, 0);
  });
});
