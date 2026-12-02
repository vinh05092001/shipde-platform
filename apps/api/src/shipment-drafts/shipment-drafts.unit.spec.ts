import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { HttpException } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import type { RbacService } from '../rbac/rbac.service';
import { authorize, orderAccess, orderContent } from './shipment-draft-access';
import { ShipmentDraftErrorFilter } from './shipment-draft-error.filter';
import { createDraftInput, mergeContent, updateDraftInput } from './shipment-draft-input';

const W1 = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const W2 = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const CID = '3f2a1b0c-9d8e-4f7a-8b6c-5d4e3f2a1b0c';
const ORDER = '9b2d3c4e-1a2b-4c3d-8e9f-0a1b2c3d4e5f';

function rejected(run: () => unknown): string[] {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    assert.equal(error.code, 'VALIDATION_ERROR');
    return (error.fields ?? []).map((f) => f.field).sort();
  }
  return assert.fail('expected VALIDATION_ERROR');
}

const legacyOrder = {
  declared_weight_g: 0,
  dimensions: { length: 10, width: 0, height: 5 },
  item_value: null,
  cod_amount: 150000n,
  fee_payer: null,
  note: '  ',
};

/** A scope reader where the user holds only W1, as a code or id grant. */
function scopedTx(warehouse_scopes = [W1]) {
  return {
    user: { findFirst: async () => ({ store_scopes: [], warehouse_scopes }) },
    warehouse: {
      findMany: async () => [
        { id: W1, code: 'WH-1' },
        { id: W2, code: 'WH-2' },
      ],
    },
    branch: { findMany: async () => [] },
  };
}

function rbacWith(permissions: string[], role = 'OPS_CSKH') {
  return {
    lockAndAuthorizeActor: async () => ({
      actorSnapshot: { userId: 'u1', merchantId: 'm1', role },
      permSet: new Set(permissions),
    }),
  } as unknown as RbacService;
}

const actor = { userId: 'u1', merchantId: 'm1', role: 'OPS_CSKH' } as ActorContext;
type Tx = Parameters<typeof authorize>[1];

describe('FEAT-SHP-01 shipment draft', () => {
  it('AC-SHP-01-04: every invalid field is reported together; NFC note, not trimmed', () => {
    const decomposed = ' Cafe\u0301 ';
    const create = createDraftInput({ source_order_id: ORDER.toUpperCase(), note: decomposed });
    assert.equal(create.source_order_id, ORDER);
    assert.equal(create.overrides.note, ' Caf\u00e9 ');
    assert.deepEqual(
      rejected(() =>
        createDraftInput({
          source_order_id: 'x',
          cod_vnd: 1.5,
          length_cm: 10,
          fee_payer: 'ME',
          note: '',
          carrier: 'GHN',
        })
      ),
      ['carrier', 'cod_vnd', 'dimensions', 'fee_payer', 'note', 'source_order_id']
    );
    assert.deepEqual(
      rejected(() => updateDraftInput({ version: 1 })),
      ['body']
    );
    assert.deepEqual(
      rejected(() => updateDraftInput({ note: 'x' })),
      ['version']
    );
    assert.deepEqual(
      rejected(() => createDraftInput(null)),
      ['body', 'source_order_id']
    );
    const cleared = updateDraftInput({
      version: 2,
      length_cm: null,
      width_cm: null,
      height_cm: null,
    });
    assert.deepEqual(cleared.changes, { length_cm: null, width_cm: null, height_cm: null });
  });

  it('AC-SHP-01-04: a legacy order without weight or payer needs them in the draft', () => {
    const base = orderContent(legacyOrder as never);
    assert.deepEqual(
      [base.length_cm, base.width_cm, base.height_cm, base.note, base.cod_vnd],
      [null, null, null, null, 150000]
    );
    assert.deepEqual(
      rejected(() => mergeContent(base, {})),
      ['fee_payer', 'weight_gram']
    );
    const merged = mergeContent(base, { weight_gram: 800, fee_payer: 'SHOP' });
    assert.equal(merged.weight_gram, 800);
    assert.equal(merged.declared_value_vnd, 0);
  });

  it('AC-SHP-01-06: permission and order scope are decided in the locked snapshot', async () => {
    const tx = scopedTx() as unknown as Tx;
    await assert.rejects(authorize(rbacWith(['order:view_create']), tx, actor), (e: unknown) => {
      return e instanceof CanonicalApiException && e.getStatus() === 403;
    });
    const admin = rbacWith(['shipment:create_update'], 'PLATFORM_ADMIN');
    await assert.rejects(authorize(admin, tx, actor), CanonicalApiException);
    const scopes = await authorize(rbacWith(['shipment:create_update']), tx, actor);
    const access = (warehouse_id: string | null) =>
      orderAccess(tx, 'm1', scopes, { branch_id: null, warehouse_id });
    assert.equal(await access(W1), 'write');
    assert.equal(await access('WH-1'), 'write');
    assert.equal(await access(W2), 'none');
    assert.equal(await access(null), 'none');
    const wide = await authorize(
      rbacWith(['shipment:create_update', 'search:tenant_wide']),
      scopedTx([]) as unknown as Tx,
      actor
    );
    // Tenant-wide search reads the draft but never grants an edit.
    assert.equal(await orderAccess(tx, 'm1', wide, { branch_id: null, warehouse_id: W2 }), 'read');
  });

  it('AC-SHP-01-07: the filter keeps canonical errors and hides everything else', () => {
    const sent: Array<{ status: number; body: Record<string, any> }> = [];
    const res = {
      headersSent: false,
      statusCode: 0,
      headers: {} as Record<string, string>,
      setHeader(name: string, value: string) {
        this.headers[name] = value;
      },
      end(text: string) {
        sent.push({ status: this.statusCode, body: JSON.parse(text) });
      },
    };
    const req = { headers: {}, correlationId: CID };
    const host = {
      switchToHttp: () => ({ getRequest: () => req, getResponse: () => res }),
    } as unknown as ArgumentsHost;
    const filter = new ShipmentDraftErrorFilter();
    filter.catch(new CanonicalApiException(409, 'VERSION_CONFLICT', 'stale'), host);
    filter.catch(new HttpException({ error: { code: 7 } }, 400), host);
    filter.catch(new Error('select * from orders where phone = 0901234567'), host);
    assert.deepEqual(
      sent.map((s) => [s.status, s.body.error.code, s.body.meta.correlation_id]),
      [
        [409, 'VERSION_CONFLICT', CID],
        [400, 'HTTP_ERROR', CID],
        [503, 'SERVICE_UNAVAILABLE', CID],
      ]
    );
    assert.equal(JSON.stringify(sent).includes('0901234567'), false);
    assert.equal(res.headers['Cache-Control'], 'private, no-store');
  });
});
