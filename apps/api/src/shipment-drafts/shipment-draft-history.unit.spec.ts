import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { ShipmentDraftVersion } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { historyPage, versionView } from './shipment-draft-history';
import { ShipmentDraftHistoryService } from './shipment-draft-history.service';
import { rewriteShipmentDraftPath } from './shipment-draft-path-guard';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const W2 = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const DRAFT = '9b2d3c4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';
const USER = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c';
const actor = { userId: 'u1', merchantId: 'm1', role: 'OPS_CSKH' } as ActorContext;

function row(version: number, cod: bigint = 1000n): ShipmentDraftVersion {
  return {
    id: `v${version}`,
    merchant_id: 'm1',
    draft_id: DRAFT,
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

/** A shop where the user holds W1 only, with one draft on an order shipped from `warehouse`. */
function harness(permissions: string[], warehouse: string) {
  const calls: string[] = [];
  const pages: unknown[] = [];
  const tx = {
    user: { findFirst: async () => ({ store_scopes: [], warehouse_scopes: [W1] }) },
    warehouse: {
      findMany: async () => [
        { id: W1, code: 'WH-1' },
        { id: W2, code: 'WH-2' },
      ],
    },
    branch: { findMany: async () => [] },
    shipmentDraft: {
      findFirst: async (args: { where: { id: string; merchant_id: string } }) => {
        calls.push(`draft:${args.where.merchant_id}`);
        return args.where.id === DRAFT
          ? { id: DRAFT, version: 3, order: { branch_id: null, warehouse_id: warehouse } }
          : null;
      },
    },
    shipmentDraftVersion: {
      findMany: async (args: unknown) => {
        pages.push(args);
        return [row(3), row(2)];
      },
      count: async () => 3,
    },
  };
  const db = { extended: { $transaction: async (run: (t: unknown) => unknown) => run(tx) } };
  const rbac = {
    lockAndAuthorizeActor: async () => {
      calls.push('authorize');
      return { actorSnapshot: actor, permSet: new Set(permissions) };
    },
  };
  const service = new ShipmentDraftHistoryService(
    db as unknown as PrismaService,
    rbac as unknown as RbacService
  );
  return { service, calls, pages };
}

const status = (code: number) => (e: unknown) =>
  e instanceof CanonicalApiException && e.getStatus() === code;

describe('FEAT-SHP-01 Slice A2a draft version history', () => {
  it('AC-SHP-01-08: lists versions newest first with author, time and paging meta', async () => {
    const { service, pages } = harness(['shipment:create_update'], W1);
    const out = await service.versions(actor, DRAFT.toUpperCase(), { page_size: '2' }, 'cid');
    assert.deepEqual(pages, [
      {
        where: { draft_id: DRAFT, merchant_id: 'm1' },
        orderBy: { version: 'desc' },
        skip: 0,
        take: 2,
      },
    ]);
    assert.deepEqual(
      out.data.map((v) => [v.version, v.created_by, v.created_at]),
      [
        [3, USER, '2026-12-03T08:03:00.000Z'],
        [2, USER, '2026-12-03T08:02:00.000Z'],
      ]
    );
    assert.deepEqual(out.meta, {
      correlation_id: 'cid',
      page: 1,
      page_size: 2,
      total: 3,
      current_version: 3,
    });
  });

  it('AC-SHP-01-08: permission comes first; scope, tenant and malformed ids are one 404', async () => {
    const denied = harness(['order:view'], W1);
    await assert.rejects(denied.service.versions(actor, DRAFT, { page: '0' }, 'c'), status(403));
    assert.deepEqual(denied.calls, ['authorize']);
    const outside = harness(['shipment:create_update'], W2);
    await assert.rejects(outside.service.versions(actor, DRAFT, {}, 'c'), status(404));
    assert.deepEqual(outside.pages, []);
    const malformed = harness(['shipment:create_update'], W1);
    await assert.rejects(malformed.service.versions(actor, 'invalid', {}, 'c'), status(404));
    assert.deepEqual(malformed.calls, ['authorize']);
    const foreign = harness(['shipment:create_update'], W1);
    await assert.rejects(foreign.service.versions(actor, W2, {}, 'c'), status(404));
    assert.deepEqual(foreign.calls, ['authorize', 'draft:m1']);
  });

  it('AC-SHP-01-08: paging accepts plain decimals in range and reports every bad value', () => {
    assert.deepEqual(historyPage(undefined, undefined), { page: 1, page_size: 50 });
    assert.deepEqual(historyPage('100000', '200'), { page: 100000, page_size: 200 });
    assert.deepEqual(
      invalidFields(() => historyPage('0', '201')),
      ['page', 'page_size']
    );
    for (const bad of ['01', '1e2', '-1', '1.5', '100001', ['1', '2'], { a: '1' }, ''])
      assert.deepEqual(
        invalidFields(() => historyPage(bad, undefined)),
        ['page']
      );
  });

  it('AC-SHP-01-08: money outside the safe integer range fails closed', () => {
    assert.equal(versionView(row(1, 9007199254740991n)).cod_vnd, 9007199254740991);
    assert.throws(() => versionView(row(1, 9007199254740992n)), RangeError);
    assert.throws(() => versionView(row(1, -1n)), RangeError);
  });

  it('AC-SHP-01-08: an undecodable draft id becomes the canonical unknown id', () => {
    const base = '/api/v1/shipment-drafts';
    assert.equal(
      rewriteShipmentDraftPath(`${base}/%FF/versions?page=2`),
      `${base}/invalid/versions?page=2`
    );
    assert.equal(rewriteShipmentDraftPath(`${base}/%E0%A4%A`), `${base}/invalid`);
    assert.equal(
      rewriteShipmentDraftPath(`${base}/${DRAFT}/versions`),
      `${base}/${DRAFT}/versions`
    );
    assert.equal(rewriteShipmentDraftPath(`${base}?x=%FF`), `${base}?x=%FF`);
    assert.equal(rewriteShipmentDraftPath('/api/v1/orders/%FF'), '/api/v1/orders/%FF');
  });
});
