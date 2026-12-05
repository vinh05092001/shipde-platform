import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { mock, test } from 'node:test';
import { permitsCarrierAction } from '../carrier-accounts/carrier-action-ceiling';
import {
  M,
  R,
  S,
  actor,
  body,
  fakeDb,
  key,
  recorder,
  request,
  service,
  shipmentRow,
} from './shipment-cancel.unit-support';

/** FEAT-CAR-03 Slice CMD (AC-CAR-03-06): the permission-profile ceiling on the cancel command. */

function envelope(error: unknown) {
  return (
    error as { getResponse(): { error: { code: string; retryable: boolean; next_action: string } } }
  ).getResponse().error;
}

function run(profile: string | null) {
  const log: string[] = [];
  const audits: { action: string; entity_id: string; new_value: Record<string, unknown> }[] = [];
  const db = fakeDb(log, {
    ...recorder(log),
    'user.findFirst': () => ({ store_scopes: ['*'], warehouse_scopes: ['*'] }),
    'warehouse.findMany': () => [{ id: 'w-1', code: 'W1' }],
    'shipment.findFirst': () => ({ id: S, branch_id: null, warehouse_id: 'W1' }),
    lock: () => [shipmentRow()],
    'carrierAccount.findFirst': () => ({ environment: 'sandbox', permission_profile: profile }),
    'shipmentCancelRequest.create': ((args: { data: object }) => ({
      ...request,
      ...args.data,
    })) as never,
    'db.auditLog.create': ((args: { data: (typeof audits)[number] }) => (
      audits.push(args.data), args.data
    )) as never,
  });
  // An explicit rejection keeps the label untouched; any answer proves the adapter was reached.
  const cancel = mock.fn(async () => ({ kind: 'REJECTED', failure_code: 'CARRIER_REJECTED' }));
  const check = mock.fn(async () => ({ allowed: true }));
  const svc = service(db, { cancel });
  (svc as unknown as { registry: { check: typeof check } }).registry.check = check;
  return { log, audits, cancel, check, result: svc.cancel(actor, S, body, key, R) };
}

test('AC-CAR-03-06: only the stored ACTION profile permits a carrier action', () => {
  assert.equal(permitsCarrierAction('ACTION'), true);
  for (const profile of ['OBSERVE', null, undefined, '', 'action', 'ACTION '])
    assert.equal(permitsCarrierAction(profile), false, String(profile));
});

test('AC-CAR-03-06: an OBSERVE or legacy account stops the cancel before dispatch', async () => {
  for (const profile of ['OBSERVE', null]) {
    const { log, audits, cancel, check, result } = run(profile);
    await assert.rejects(result, (error: unknown) => {
      assert.deepEqual(envelope(error), {
        ...envelope(error),
        code: 'CARRIER_ACTION_NOT_PERMITTED',
        retryable: false,
        next_action: 'GRANT_CARRIER_ACTION',
      });
      return true;
    });
    assert.equal(cancel.mock.callCount(), 0, 'adapter never called');
    assert.equal(check.mock.callCount(), 0, 'capability never consulted');
    assert.ok(!log.includes('shipmentCancelRequest.create'), 'nothing recorded under the key');
    assert.ok(!log.includes('auditLog.create'), 'no audit inside the rolled-forward plan');
    // One denial row, written on the root client after planning ended, names no tracking data.
    assert.deepEqual(audits, [
      {
        merchant_id: M,
        user_id: 'u1',
        actor: 'u1',
        action: 'CARRIER_ACTION_DENIED',
        entity_type: 'Shipment',
        entity_id: S,
        new_value: {
          correlation_id: R,
          carrier_account_id: M,
          command: 'CANCEL',
          permission_profile: profile,
        },
      },
    ]);
    assert.ok(!log.some((entry) => entry.startsWith('ROOT_IN_TX:')));
  }
});

test('AC-CAR-03-06: ACTION lets the cancel through to the capability check and the adapter', async () => {
  const { log, audits, cancel, check, result } = run('ACTION');
  const { data } = await result;
  assert.equal(data.status, 'REJECTED');
  assert.equal(check.mock.callCount(), 1);
  assert.equal(cancel.mock.callCount(), 1);
  assert.ok(log.indexOf('carrierAccount.findFirst') < log.indexOf('shipmentCancelRequest.create'));
  assert.equal(audits.length, 0);
});
