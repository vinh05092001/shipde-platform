import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { BILLING_PERMISSION, type BillingActor } from './billing.service';
import { ADJUSTMENT_BODY_LIMIT, readAdjustmentBody } from './usage-adjustment-body';
import { adjustmentInput, adjustmentRequestHash, netAfter } from './usage-adjustment-input';
import { UsageAdjustmentService } from './usage-adjustment.service';

const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const EVENT = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const FOREIGN = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const ACCOUNT = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
const CORRELATION = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
const KEY = 'adjust-key-0001-aaaa';

type Adj = Record<string, any>;

function fixture(opts: { role?: string; perms?: string[]; warehouses?: string[] } = {}) {
  const adjustments: Adj[] = [];
  const audits: any[] = [];
  let clock = Date.parse('2026-12-20T03:00:00.000Z');
  const tx = {
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      if (sql.includes('clock_timestamp')) return [{ now: new Date(clock++) }];
      if (sql.includes('FROM billable_events')) {
        assert.match(sql, /FOR UPDATE/);
        // Only this shop's charge exists for the session shop.
        return values[0] === EVENT && values[1] === SHOP
          ? [{ id: EVENT, waybill: 'W1', carrier_account_id: ACCOUNT }]
          : [];
      }
      return [];
    },
    deviceSession: { findFirst: async () => ({ id: 'session' }) },
    user: {
      findFirst: async () => ({ store_scopes: ['*'], warehouse_scopes: opts.warehouses ?? ['*'] }),
    },
    warehouse: { findMany: async () => [{ id: 'wh-a', code: 'WH-A' }] },
    branch: { findMany: async () => [] },
    billingAdjustment: {
      findUnique: async ({ where }: any) => {
        const k = where.merchant_id_idempotency_key;
        return (
          adjustments.find(
            (a) => a.merchant_id === k.merchant_id && a.idempotency_key === k.idempotency_key
          ) ?? null
        );
      },
      count: async ({ where }: any) =>
        adjustments.filter(
          (a) =>
            a.merchant_id === where.merchant_id &&
            a.billable_event_id === where.billable_event_id &&
            a.kind === where.kind
        ).length,
      create: async ({ data }: any) => {
        const row = { id: `adj-${adjustments.length + 1}`, ...data };
        adjustments.push(row);
        return row;
      },
    },
    auditLog: { create: async (row: unknown) => audits.push(row) },
  };
  const rbac = {
    lockAndAuthorizeActor: async (_tx: unknown, actor: BillingActor) => ({
      actorSnapshot: { ...actor, role: opts.role ?? 'ACCOUNTANT' },
      permSet: new Set(opts.perms ?? [BILLING_PERMISSION]),
    }),
  };
  const db = { $transaction: (run: (t: unknown) => unknown) => run(tx) };
  const service = new UsageAdjustmentService(db as never, rbac as never);
  const actor = { userId: USER, merchantId: SHOP, sessionId: 'session' } as BillingActor;
  const adjust = (body: unknown, key: unknown = KEY) =>
    service.adjust(actor, () => adjustmentInput(body, key), CORRELATION);
  return { adjust, adjustments, audits };
}

const waive = { billable_event_id: EVENT, kind: 'WAIVER', reason_code: 'AUDIT_REVERSED' };
const reinstate = { billable_event_id: EVENT, kind: 'REINSTATEMENT', reason_code: 'CORRECTION' };

async function rejects(promise: Promise<unknown>, status: number, code: string) {
  await assert.rejects(promise, (err: unknown) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), status);
    assert.equal(err.code, code);
    return true;
  });
}

function fields(fn: () => unknown): string[] {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    const body = JSON.stringify(err.getResponse());
    assert.doesNotMatch(body, /not-a-uuid|REFUND|short/);
    return (err.getResponse() as any).error?.fields?.map((f: any) => f.field) ?? [];
  }
  return assert.fail('expected 400');
}

test('AC-BIL-02-05 a waiver then a reinstatement, each audited with net units and no key', async () => {
  const { adjust, adjustments, audits } = fixture();
  const first = await adjust(waive, KEY);
  assert.equal(first.created, true);
  assert.deepEqual(
    [first.data.kind, first.data.units, first.data.charge_net_units, first.data.waybill],
    ['WAIVER', -1, 0, 'W1']
  );
  const second = await adjust(reinstate, 'adjust-key-0002-bbbb');
  assert.deepEqual([second.data.units, second.data.charge_net_units], [1, 1]);
  // Dated by the clock under the lock, so the reinstatement follows the waiver in the ledger.
  assert.ok(Date.parse(second.data.created_at) > Date.parse(first.data.created_at));
  assert.equal(adjustments[0].request_hash, adjustmentRequestHash(waive as never));
  assert.equal(audits.length, 2);
  const audit = audits[0].data;
  assert.equal(audit.action, 'BILLING_ADJUSTED');
  assert.equal(audit.entity_id, EVENT);
  assert.deepEqual(audit.old_value, { net_units: 1 });
  assert.equal(audit.new_value.net_units, 0);
  assert.equal(audit.new_value.correlation_id, CORRELATION);
  assert.doesNotMatch(JSON.stringify(audits), new RegExp(`${KEY}|request_hash`));
});

test('AC-BIL-02-06 the net-units guard keeps a charge at 0 or 1', async () => {
  assert.deepEqual(
    [netAfter('WAIVER', 0, 0), netAfter('WAIVER', 1, 0), netAfter('WAIVER', 1, 1)],
    [0, null, 0]
  );
  assert.deepEqual([netAfter('REINSTATEMENT', 0, 0), netAfter('REINSTATEMENT', 1, 0)], [null, 1]);
  const { adjust, adjustments, audits } = fixture();
  await rejects(adjust(reinstate, 'adjust-key-0003-cccc'), 409, 'INVALID_STATE_TRANSITION');
  await adjust(waive, KEY);
  await rejects(adjust(waive, 'adjust-key-0004-dddd'), 409, 'INVALID_STATE_TRANSITION');
  assert.equal(adjustments.length, 1);
  assert.equal(audits.length, 1);
});

test('AC-BIL-02-07 the same key replays, another request with it conflicts, a bad key is 400', async () => {
  const { adjust, adjustments, audits } = fixture();
  const first = await adjust(waive, KEY);
  const replay = await adjust(waive, KEY);
  assert.equal(replay.created, false);
  assert.deepEqual(replay.data, first.data);
  assert.equal(adjustments.length, 1);
  assert.equal(audits.length, 1);
  await rejects(adjust({ ...waive, reason_code: 'CORRECTION' }, KEY), 409, 'IDEMPOTENCY_CONFLICT');
  assert.deepEqual(
    fields(() => adjustmentInput(waive, undefined)),
    ['Idempotency-Key']
  );
  for (const bad of ['short', 'has space in the key 123', 'x'.repeat(129)])
    assert.deepEqual(
      fields(() => adjustmentInput(waive, bad)),
      ['Idempotency-Key']
    );
});

test('AC-BIL-02-08 only a shop-wide permitted actor adjusts; the body is checked after', async () => {
  // Denied before validation: an invalid body still gets 403, never 400.
  const invalid = { kind: 'REFUND' };
  await rejects(fixture({ perms: ['order:view'] }).adjust(invalid), 403, 'FORBIDDEN');
  await rejects(fixture({ role: 'PLATFORM_ADMIN' }).adjust(invalid), 403, 'FORBIDDEN');
  const scoped = fixture({ warehouses: ['WH-A'] });
  await rejects(scoped.adjust(waive), 403, 'FORBIDDEN');
  assert.equal(scoped.adjustments.length, 0);
  // The system Owner is unscoped.
  const owner = fixture({ role: 'OWNER', warehouses: [] });
  assert.equal((await owner.adjust(waive)).created, true);
  // A charge of another shop (or none) is 404, nothing written.
  const other = fixture();
  await rejects(other.adjust({ ...waive, billable_event_id: FOREIGN }), 404, 'RESOURCE_NOT_FOUND');
  assert.equal(other.audits.length, 0);
});

test('AC-BIL-02-09 closed body fields are named without echo; malformed or large bodies refused', async () => {
  assert.deepEqual(
    fields(() =>
      adjustmentInput(
        { billable_event_id: 'not-a-uuid', kind: 'REFUND', reason_code: 'GOODWILL', x: 1 },
        KEY
      )
    ),
    ['body', 'billable_event_id', 'kind', 'reason_code']
  );
  assert.deepEqual(
    fields(() => adjustmentInput({}, KEY)),
    ['billable_event_id', 'kind', 'reason_code']
  );
  assert.deepEqual(
    fields(() => adjustmentInput([], KEY)),
    ['body']
  );
  const parsed = adjustmentInput({ ...waive, billable_event_id: EVENT.toUpperCase() }, KEY);
  assert.equal(parsed.billable_event_id, EVENT);

  const request = (contentType: string, text: string, length = String(Buffer.byteLength(text))) => {
    const listeners: Record<string, (arg?: unknown) => void> = {};
    const req: any = {
      bankStatementBody: { contentType, declaredLength: length, limit: ADJUSTMENT_BODY_LIMIT },
      on: (event: string, fn: (arg?: unknown) => void) => {
        listeners[event] = fn;
        if (event === 'end')
          queueMicrotask(() => {
            listeners.data?.(Buffer.from(text));
            listeners.end?.();
          });
        return req;
      },
      resume: () => undefined,
    };
    return req;
  };
  assert.deepEqual(
    await readAdjustmentBody(request('application/json', JSON.stringify(waive))),
    waive
  );
  for (const [type, text] of [
    ['application/json', '{"kind":'],
    ['application/json', '{"kind":"WAIVER","kind":"REINSTATEMENT"}'],
    ['text/plain', JSON.stringify(waive)],
  ])
    await rejects(readAdjustmentBody(request(type, text)), 400, 'VALIDATION_ERROR');
  await rejects(
    readAdjustmentBody(request('application/json', 'x', String(ADJUSTMENT_BODY_LIMIT + 1))),
    413,
    'PAYLOAD_TOO_LARGE'
  );
});
