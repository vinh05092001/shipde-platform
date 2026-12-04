import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { type SyncDb, dispatchSourceOrderSync, syncVerdict } from './source-order-sync';

/** FEAT-SHP-06 A2 (D16): the worker consumer of SOURCE_ORDER_SHIPPING_STATUS events. */

const M = '11111111-1111-4111-8111-111111111111';
const O = '44444444-4444-4444-8444-444444444444';
const payload = (extra: object = {}) => ({
  schema_version: 1,
  merchant_id: M,
  order_id: O,
  shipping_status: 'CANCELLED',
  ...extra,
});

/** An outbox table in memory and an order table answering by (id, merchant_id). */
function memoryDb(events: { id: string; payload: unknown; status: string }[], source: string) {
  const reads: object[] = [];
  const db: SyncDb = {
    outboxEvent: {
      findMany: async () => events.filter((e) => e.status === 'PENDING'),
      updateMany: async (args: object) => {
        const { where, data } = args as {
          where: { id: string; status: string };
          data: { status: string; last_error: string | null };
        };
        const row = events.find((e) => e.id === where.id && e.status === where.status);
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    order: {
      findFirst: async (args: object) => {
        reads.push(args);
        const { where } = args as { where: { id: string; merchant_id: string } };
        return where.id === O && where.merchant_id === M ? { source_type: source } : null;
      },
    },
  };
  return { db, reads };
}

test('AC-SHP-06-07: a manual order event is published once', async () => {
  const events = [{ id: 'e1', payload: payload(), status: 'PENDING' }];
  const { db, reads } = memoryDb(events, 'manual');
  assert.deepEqual(await dispatchSourceOrderSync(db), { published: 1, failed: 0 });
  assert.equal(events[0].status, 'PUBLISHED');
  // The order is read merchant-scoped.
  assert.deepEqual((reads[0] as { where: object }).where, { id: O, merchant_id: M });
  // A second tick finds nothing to settle.
  assert.deepEqual(await dispatchSourceOrderSync(db), { published: 0, failed: 0 });
});

test('AC-SHP-06-07: a Pancake order event is dead-lettered, never reported published', async () => {
  const events = [{ id: 'e2', payload: payload(), status: 'PENDING' }];
  const { db } = memoryDb(events, 'pancake');
  assert.deepEqual(await dispatchSourceOrderSync(db), { published: 0, failed: 1 });
  assert.deepEqual(
    [events[0].status, (events[0] as { last_error?: string }).last_error],
    ['FAILED', 'SOURCE_ADAPTER_UNAVAILABLE']
  );
});

test('D16: a settle that lost the race to another tick counts nothing', async () => {
  const events = [{ id: 'e3', payload: payload(), status: 'PENDING' }];
  const { db } = memoryDb(events, 'manual');
  const update = db.outboxEvent.updateMany;
  db.outboxEvent.updateMany = async (args) => {
    events[0].status = 'PUBLISHED'; // another dispatcher settled it first
    return update(args);
  };
  assert.deepEqual(await dispatchSourceOrderSync(db), { published: 0, failed: 0 });
});

test('D16: malformed payloads and a missing order are failed with their reason', () => {
  const manual = { source_type: 'manual' };
  assert.deepEqual(syncVerdict(null, manual), { kind: 'FAILED', error: 'MALFORMED_PAYLOAD' });
  assert.deepEqual(syncVerdict(payload({ schema_version: 2 }), manual).kind, 'FAILED');
  assert.deepEqual(syncVerdict(payload({ order_id: 'x' }), manual).kind, 'FAILED');
  assert.deepEqual(syncVerdict(Object.create(payload()), manual).kind, 'FAILED');
  assert.deepEqual(syncVerdict(payload(), null), {
    kind: 'FAILED',
    error: 'SOURCE_ORDER_NOT_FOUND',
  });
  assert.deepEqual(syncVerdict(payload(), manual), { kind: 'PUBLISHED' });
});
