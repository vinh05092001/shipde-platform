import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { recordOutcome } from './cancel-store';
import { sourceSyncKey } from './source-sync';
import {
  type Answers,
  M,
  O,
  R,
  S,
  actor,
  fakeDb,
  request,
  shipmentRow,
} from './shipment-cancel.unit-support';

/** FEAT-SHP-06 A2 (D15, D16): the source sync inside the confirmed-cancel transaction. */

const CID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

async function confirm(extra: Answers, cid = CID) {
  const log: string[] = [];
  const writes: Record<string, unknown[]> = { order: [], outbox: [], audit: [] };
  const answers: Answers = {
    lock: () => [shipmentRow()],
    'shipmentCancelRequest.updateMany': () => ({ count: 1 }),
    'shipment.updateMany': () => ({ count: 1 }),
    'shipment.count': () => 0,
    'order.updateMany': ((args: unknown) => (writes.order.push(args), { count: 1 })) as never,
    'outboxEvent.upsert': ((args: unknown) => (writes.outbox.push(args), {})) as never,
    'auditLog.create': ((args: unknown) => (writes.audit.push(args), {})) as never,
    ...extra,
  };
  const db = fakeDb(log, answers) as unknown as {
    $transaction: (fn: (tx: never) => Promise<unknown>) => Promise<unknown>;
  };
  await db.$transaction((tx) =>
    recordOutcome(tx, actor, { ...request } as never, { kind: 'SUCCEEDED' } as never, cid)
  );
  return { log, writes };
}

const auditFacts = (writes: Record<string, unknown[]>) =>
  (writes.audit[0] as { data: { new_value: Record<string, unknown> } }).data.new_value;

test('AC-SHP-06-07: a confirmed cancel of the last live shipment marks the order and writes one event', async () => {
  const { log, writes } = await confirm({});
  // The order row is locked after the shipment row and before the live-shipment count.
  assert.ok(log.indexOf('lock') < log.indexOf('orderLock'));
  assert.ok(log.indexOf('orderLock') < log.indexOf('shipment.count'));
  assert.ok(log.indexOf('shipment.count') < log.indexOf('order.updateMany'));
  const update = writes.order[0] as { where: object; data: { shipping_status: string } };
  assert.deepEqual(update.where, { id: O, merchant_id: M });
  assert.equal(update.data.shipping_status, 'CANCELLED');
  assert.equal(writes.outbox.length, 1);
  const upsert = writes.outbox[0] as {
    where: { idempotency_key: string };
    update: object;
    create: { event_type: string; payload: Record<string, unknown>; correlation_id: string };
  };
  assert.equal(upsert.where.idempotency_key, sourceSyncKey(M, S));
  assert.deepEqual(upsert.update, {});
  assert.equal(upsert.create.event_type, 'SOURCE_ORDER_SHIPPING_STATUS');
  assert.equal(upsert.create.correlation_id, CID);
  const { occurred_at, ...ids } = upsert.create.payload;
  assert.equal(typeof occurred_at, 'string');
  assert.deepEqual(ids, {
    schema_version: 1,
    merchant_id: M,
    order_id: O,
    source_system: 'MANUAL',
    shipment_id: S,
    cancel_request_id: R,
    shipping_status: 'CANCELLED',
  });
  assert.equal(auditFacts(writes).source_order_synced, true);
});

test('AC-SHP-06-07: an order with another live shipment is left as it is and gets no event', async () => {
  const { writes } = await confirm({ 'shipment.count': () => 1 });
  assert.deepEqual([writes.order.length, writes.outbox.length], [0, 0]);
  assert.equal(auditFacts(writes).source_order_synced, false);
});

test('AC-SHP-06-07: a confirmation of a shipment already cancelled syncs nothing again', async () => {
  const { log, writes } = await confirm({ 'shipment.updateMany': () => ({ count: 0 }) });
  assert.ok(!log.includes('orderLock'));
  assert.deepEqual([writes.order.length, writes.outbox.length], [0, 0]);
});

test('D8/D16: a non-UUID correlation id never reaches the outbox row', async () => {
  const { writes } = await confirm({}, 'phone-0901234567');
  const { correlation_id } = (writes.outbox[0] as { create: { correlation_id: string } }).create;
  assert.notEqual(correlation_id, 'phone-0901234567');
  assert.match(correlation_id, /^[0-9a-f-]{36}$/);
});

test('D15: a missing source order is a broken invariant, not a silent skip', async () => {
  await assert.rejects(confirm({ orderLock: () => [] }), /source order/);
});
