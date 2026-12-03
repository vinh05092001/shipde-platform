import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { ShipmentDraft, ShipmentDraftVersion } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { discardInput, draftListQuery } from './shipment-draft-lifecycle';
import { ShipmentDraftLifecycleService } from './shipment-draft-lifecycle.service';
import { rewriteShipmentDraftPath } from './shipment-draft-path-guard';
import { RELEASED_STATUSES } from './shipment-draft-store';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const W2 = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const DRAFT = '9b2d3c4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const OLDER = '1b2d3c4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const ORDER = '4d5e6f70-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const USER = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c';
const CID = '7a6b5c4d-3e2f-4a1b-8c9d-0e1f2a3b4c5d';
const actor = { userId: USER, merchantId: 'm1', role: 'OPS_CSKH' } as ActorContext;
const PERM = 'shipment:create_update';

function draftRow(id: string, status: string, version: number): ShipmentDraft {
  const at = new Date(Date.UTC(2026, 11, 3, 8, version));
  return {
    id,
    merchant_id: 'm1',
    order_id: ORDER,
    status,
    version,
    create_idempotency_key: 'k'.repeat(16),
    create_request_hash: '0'.repeat(64),
    created_by: USER,
    created_at: at,
    updated_by: USER,
    updated_at: at,
  };
}

function versionRow(draft_id: string, version: number, cod = 1000n): ShipmentDraftVersion {
  return {
    id: `${draft_id}:${version}`,
    merchant_id: 'm1',
    draft_id,
    version,
    weight_gram: 500,
    length_cm: null,
    width_cm: null,
    height_cm: null,
    declared_value_vnd: 0n,
    cod_vnd: cod,
    fee_payer: 'SHOP',
    note: null,
    created_by: USER,
    created_at: new Date(Date.UTC(2026, 11, 3, 8, version)),
  };
}

/** A shop where the user holds W1 only; the draft's order ships from `warehouse`. */
function harness(permissions: string[], warehouse: string, status = 'DRAFT', cod = 1000n) {
  const calls: string[] = [];
  let draft = draftRow(DRAFT, status, 2);
  const order = { branch_id: null, warehouse_id: warehouse };
  const tx = {
    user: { findFirst: async () => ({ store_scopes: [], warehouse_scopes: [W1] }) },
    warehouse: {
      findMany: async () => [
        { id: W1, code: 'WH-1' },
        { id: W2, code: 'WH-2' },
      ],
    },
    branch: { findMany: async () => [] },
    order: {
      findFirst: async (args: { where: { id: string } }) => {
        calls.push('order');
        return args.where.id === ORDER ? { id: ORDER, ...order } : null;
      },
    },
    shipmentDraft: {
      findFirst: async (args: { where: { id: string } }) =>
        args.where.id === DRAFT ? { ...draft, order } : null,
      updateMany: async (args: { where: object; data: { status: string } }) => {
        calls.push(`claim:${JSON.stringify(args.where)}`);
        draft = { ...draft, status: args.data.status };
        return { count: 1 };
      },
      findMany: async (args: { skip: number; take: number }) => {
        calls.push(`list:${args.skip}:${args.take}`);
        return [draftRow(DRAFT, 'DRAFT', 2), draftRow(OLDER, 'DISCARDED', 1)];
      },
      count: async () => 2,
    },
    shipmentDraftVersion: {
      findFirst: async () => versionRow(DRAFT, 2),
      findMany: async () => [versionRow(OLDER, 1), versionRow(DRAFT, 2, cod)],
    },
    auditLog: {
      create: async (args: { data: { action: string; new_value: object } }) => {
        calls.push(`audit:${args.data.action}:${JSON.stringify(args.data.new_value)}`);
      },
    },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const rbac = {
    lockAndAuthorizeActor: async () => {
      calls.push('authorize');
      return { actorSnapshot: actor, permSet: new Set(permissions) };
    },
  };
  const service = new ShipmentDraftLifecycleService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService
  );
  return { service, calls };
}

function rejected(code: number, errorCode: string, extra?: object) {
  return (e: unknown) => {
    assert.ok(e instanceof CanonicalApiException);
    assert.equal(e.getStatus(), code);
    const body = e.getResponse() as { error: Record<string, unknown> };
    assert.equal(body.error.code, errorCode);
    for (const [key, value] of Object.entries(extra ?? {})) assert.equal(body.error[key], value);
    return true;
  };
}

function invalidFields(run: () => unknown): string[] {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    assert.equal(error.getStatus(), 400);
    return (error.fields ?? []).map((f) => f.field);
  }
  return assert.fail('expected VALIDATION_ERROR');
}

describe('FEAT-SHP-01 Slice A2b discard and per-order draft list', () => {
  it('AC-SHP-01-08: discard claims the current DRAFT version once and audits ids only', async () => {
    const { service, calls } = harness([PERM], W1);
    const out = await service.discard(actor, DRAFT.toUpperCase(), { version: 2 }, CID);
    assert.equal(out.data.status, 'DISCARDED');
    assert.equal(out.data.version, 2);
    assert.deepEqual(calls, [
      'authorize',
      `claim:${JSON.stringify({ id: DRAFT, merchant_id: 'm1', version: 2, status: 'DRAFT' })}`,
      `audit:SHIPMENT_DRAFT_DISCARD:${JSON.stringify({ correlation_id: CID, source_order_id: ORDER, version: 2 })}`,
    ]);
    // A retry of the same discard answers the discarded draft again, without a second claim or audit.
    const again = harness([PERM], W1, 'DISCARDED');
    assert.equal(
      (await again.service.discard(actor, DRAFT, { version: 1 }, CID)).data.status,
      'DISCARDED'
    );
    assert.deepEqual(again.calls, ['authorize']);
  });

  it('AC-SHP-01-08: stale, sent, read-only, foreign and unauthorised discards change nothing', async () => {
    const stale = harness([PERM], W1);
    await assert.rejects(
      stale.service.discard(actor, DRAFT, { version: 1 }, CID),
      rejected(409, 'VERSION_CONFLICT', { current_version: 2 })
    );
    const sent = harness([PERM], W1, 'CREATING');
    await assert.rejects(
      sent.service.discard(actor, DRAFT, { version: 2 }, CID),
      rejected(409, 'SHIPMENT_NOT_EDITABLE')
    );
    // A draft whose waybill was linked (FEAT-SHP-04, CREATED) is not discarded either.
    const linked = harness([PERM], W1, 'CREATED');
    await assert.rejects(
      linked.service.discard(actor, DRAFT, { version: 2 }, CID),
      rejected(409, 'SHIPMENT_NOT_EDITABLE')
    );
    const readOnly = harness([PERM, 'search:tenant_wide'], W2);
    await assert.rejects(
      readOnly.service.discard(actor, DRAFT, { version: 2 }, CID),
      rejected(403, 'SCOPE_FORBIDDEN')
    );
    const outside = harness([PERM], W2);
    await assert.rejects(
      outside.service.discard(actor, DRAFT, { version: 2 }, CID),
      rejected(404, 'RESOURCE_NOT_FOUND')
    );
    const denied = harness(['order:view'], W1);
    await assert.rejects(
      denied.service.discard(actor, DRAFT, { bad: 1 }, CID),
      rejected(403, 'FORBIDDEN_PERMISSION_REQUIRED')
    );
    for (const h of [stale, sent, readOnly, outside, denied])
      assert.ok(!h.calls.some((c) => c.startsWith('claim') || c.startsWith('audit')));
  });

  it('AC-SHP-01-08: the discard body is exactly an integer version', () => {
    assert.deepEqual(discardInput({ version: 3 }), { version: 3 });
    assert.deepEqual(
      invalidFields(() => discardInput({})),
      ['version']
    );
    assert.deepEqual(
      invalidFields(() => discardInput({ version: 1, note: 'x' })),
      ['note']
    );
    for (const bad of [0, 1.5, '2', null, 2_147_483_648])
      assert.deepEqual(
        invalidFields(() => discardInput({ version: bad })),
        ['version']
      );
    for (const bad of [undefined, null, [], 'x'])
      assert.deepEqual(
        invalidFields(() => discardInput(bad)),
        ['body']
      );
  });

  it('AC-SHP-01-08: a discarded draft frees the order like a failed create', () => {
    assert.deepEqual([...RELEASED_STATUSES], ['CREATE_FAILED', 'DISCARDED']);
  });

  it("AC-SHP-01-08: lists an order's drafts newest first at their current versions", async () => {
    const { service, calls } = harness([PERM], W1);
    const out = await service.listForOrder(actor, { source_order_id: ORDER, page_size: '10' }, CID);
    assert.deepEqual(
      out.data.map((d) => [d.id, d.status, d.version, d.cod_vnd]),
      [
        [DRAFT, 'DRAFT', 2, 1000],
        [OLDER, 'DISCARDED', 1, 1000],
      ]
    );
    assert.deepEqual(out.meta, { correlation_id: CID, page: 1, page_size: 10, total: 2 });
    assert.deepEqual(calls, ['authorize', 'order', 'list:0:10']);
  });

  it('AC-SHP-01-08: list checks permission, then every parameter, then the order scope', async () => {
    const denied = harness(['order:view'], W1);
    await assert.rejects(
      denied.service.listForOrder(actor, {}, CID),
      rejected(403, 'FORBIDDEN_PERMISSION_REQUIRED')
    );
    assert.deepEqual(denied.calls, ['authorize']);
    assert.deepEqual(
      invalidFields(() => draftListQuery({ page: '0', page_size: '201' })),
      ['source_order_id', 'page', 'page_size']
    );
    for (const bad of ['nope', [ORDER, ORDER], { a: ORDER }])
      assert.deepEqual(
        invalidFields(() => draftListQuery({ source_order_id: bad })),
        ['source_order_id']
      );
    const outside = harness([PERM], W2);
    await assert.rejects(
      outside.service.listForOrder(actor, { source_order_id: ORDER }, CID),
      rejected(404, 'RESOURCE_NOT_FOUND')
    );
    assert.deepEqual(outside.calls, ['authorize', 'order']);
    const unsafe = harness([PERM], W1, 'DRAFT', 9007199254740992n);
    await assert.rejects(
      unsafe.service.listForOrder(actor, { source_order_id: ORDER }, CID),
      RangeError
    );
  });

  it('AC-SHP-01-08: an undecodable id on discard becomes the canonical unknown id', () => {
    const base = '/api/v1/shipment-drafts';
    assert.equal(rewriteShipmentDraftPath(`${base}/%FF/discard`), `${base}/invalid/discard`);
    assert.equal(rewriteShipmentDraftPath(`${base}/${DRAFT}/discard`), `${base}/${DRAFT}/discard`);
  });
});
