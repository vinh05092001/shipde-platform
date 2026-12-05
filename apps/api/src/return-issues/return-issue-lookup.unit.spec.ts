import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { lookupReturnForIssue } from './return-issue-lookup';

function setup(perms = ['shipment:receive_return']) {
  const merchantId = randomUUID();
  const actor = { merchantId, userId: randomUUID(), sessionId: randomUUID() } as never;
  const returnId = randomUUID();
  const receivedAt = new Date(7000);
  const state = { scopes: ['*'], calls: [] as string[], withReturn: true };
  const shipments = [{ merchant_id: merchantId, tracking_code: 'GHN-RET-0006' }];
  const db: any = {
    returnRecord: {
      findFirst: async ({ where, select }: any) => {
        state.calls.push('returnRecord.findFirst');
        if (where.merchant_id !== merchantId) return null;
        // The lookup by waybill (D18).
        if (!where.OR) {
          const hit = shipments.find(
            (s) =>
              s.merchant_id === where.shipment.merchant_id &&
              s.tracking_code === where.shipment.tracking_code
          );
          if (!hit || !state.withReturn) return null;
          assert.deepEqual(Object.keys(select).sort(), ['id', 'received_at', 'shipment']);
          return {
            id: returnId,
            received_at: receivedAt,
            shipment: { tracking_code: 'GHN-RET-0006' },
          };
        }
        // The exact-row scope probe: by ID only.
        assert.deepEqual(where.OR, [{ id: returnId }]);
        return {
          id: returnId,
          return_warehouse_id: 'warehouse',
          shipment: { branch_id: 'branch' },
        };
      },
    },
    user: {
      findFirst: async () => ({
        status: 'active',
        warehouse_scopes: state.scopes,
        store_scopes: ['*'],
      }),
    },
  };
  const rbac = { getActorPermissions: async () => perms };
  const lookup = (query: unknown) => lookupReturnForIssue(db, rbac as never, actor, query);
  return { lookup, returnId, receivedAt, state };
}

const rejects =
  (status: number, code: string, field?: string, fieldCode?: string) => (e: unknown) => {
    if (!(e instanceof CanonicalApiException) || e.getStatus() !== status || e.code !== code)
      return false;
    if (field === undefined) return true;
    return e.fields?.[0]?.field === field && e.fields?.[0]?.code === fieldCode;
  };

test('AC-RET-06-18 finds the return of a waybill, matched upper-case', async () => {
  const s = setup();
  const found = await s.lookup({ waybill: 'ghn-ret-0006' });
  assert.deepEqual(found, {
    return_id: s.returnId,
    waybill: 'GHN-RET-0006',
    received_at: s.receivedAt.toISOString(),
  });
  assert.ok(s.state.calls.every((c) => c.endsWith('.findFirst')));
});

test('AC-RET-06-19 permission, then query, then one 404, then exact-row scope', async () => {
  const denied = setup([]);
  // Permission comes before the query is read: even a malformed query is 403.
  await assert.rejects(denied.lookup({ nope: '1' }), rejects(403, 'FORBIDDEN'));
  assert.deepEqual(denied.state.calls, []);

  const s = setup();
  const bad: [unknown, string, string][] = [
    [{}, 'waybill', 'REQUIRED'],
    [{ waybill: ['A', 'B'] }, 'waybill', 'INVALID_VALUE'],
    [{ waybill: { x: '1' } }, 'waybill', 'INVALID_VALUE'],
    [{ waybill: '' }, 'waybill', 'INVALID_VALUE'],
    [{ waybill: 'GHN 1' }, 'waybill', 'INVALID_VALUE'],
    [{ waybill: 'A'.repeat(129) }, 'waybill', 'INVALID_VALUE'],
    [{ waybill: 'A', page: '1' }, 'page', 'UNKNOWN_FIELD'],
    [{ waybill: 'A', 'Nguyen Van A': '1' }, 'query', 'UNKNOWN_FIELD'],
  ];
  for (const [query, field, code] of bad) {
    const error = await s.lookup(query).catch((e: unknown) => e);
    assert.ok(rejects(400, 'VALIDATION_ERROR', field, code)(error), JSON.stringify(query));
    // The value is never quoted back.
    assert.ok(!JSON.stringify((error as CanonicalApiException).getResponse()).includes('GHN 1'));
  }
  assert.deepEqual(s.state.calls, []);

  await assert.rejects(s.lookup({ waybill: 'UNKNOWN-1' }), rejects(404, 'RETURN_NOT_FOUND'));
  s.state.withReturn = false;
  await assert.rejects(s.lookup({ waybill: 'GHN-RET-0006' }), rejects(404, 'RETURN_NOT_FOUND'));
  const other = setup();
  // Another shop's session never sees this shop's shipment.
  await assert.rejects(other.lookup({ waybill: 'ghn-ret-0007' }), rejects(404, 'RETURN_NOT_FOUND'));

  const scoped = setup();
  scoped.state.scopes = ['another-warehouse'];
  await assert.rejects(scoped.lookup({ waybill: 'GHN-RET-0006' }), rejects(403, 'SCOPE_FORBIDDEN'));
});
