import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  FAILURE_CODES,
  EXPIRED,
  normalizeCancel,
  settle,
  within,
  type CarrierCancelGateway,
  type CarrierCancelRequest,
} from './cancel-gateway';
import { CANCEL_STATUSES, REASON_CODES, cancelInput, cancelKey } from './cancel-input';
import { outcomeStatus } from './cancel-store';
import { ShipmentCancelService } from './shipment-cancel.service';

function fieldsOf(run: () => unknown): string[] {
  try {
    run();
  } catch (error) {
    const body = (
      error as { getResponse(): { error: { fields: { field: string; code: string }[] } } }
    ).getResponse();
    return body.error.fields.map((f) => `${f.field}:${f.code}`);
  }
  return [];
}

test('AC-SHP-06-02: the cancel needs an explicit confirmation, a known reason and a key', () => {
  assert.deepEqual(
    fieldsOf(() => cancelInput({ reason_code: 'OTHER' })),
    ['confirm:CONFIRMATION_REQUIRED']
  );
  assert.deepEqual(
    fieldsOf(() => cancelInput({ confirm: 'true', reason_code: 'x', note: 'a' })),
    ['note:UNKNOWN_FIELD', 'confirm:CONFIRMATION_REQUIRED', 'reason_code:INVALID']
  );
  assert.deepEqual(
    fieldsOf(() => cancelInput([])),
    ['body:INVALID']
  );
  assert.deepEqual(cancelInput({ confirm: true, reason_code: 'DUPLICATE' }), {
    confirm: true,
    reason_code: 'DUPLICATE',
  });
  assert.deepEqual(
    fieldsOf(() => cancelKey('short')),
    ['Idempotency-Key:INVALID']
  );
  assert.equal(cancelKey('k'.repeat(16)), 'k'.repeat(16));
});

test('AC-SHP-06-03: only a carrier SUCCEEDED records CANCELLED; anything malformed is unknown', () => {
  assert.deepEqual(outcomeStatus(normalizeCancel({ kind: 'SUCCEEDED' })), {
    status: 'CANCELLED',
    failure_code: null,
  });
  assert.deepEqual(outcomeStatus(normalizeCancel({ kind: 'REJECTED', failure_code: 'weird' })), {
    status: 'REJECTED',
    failure_code: 'CARRIER_REJECTED',
  });
  assert.deepEqual(
    outcomeStatus(normalizeCancel({ kind: 'NOT_SENT', failure_code: 'CARRIER_UNSUPPORTED' })),
    { status: 'MANUAL_REQUIRED', failure_code: 'CARRIER_UNSUPPORTED' }
  );
  for (const raw of [null, 'SUCCEEDED', { kind: 'NOT_SENT' }, Object.create({ kind: 'SUCCEEDED' })])
    assert.equal(outcomeStatus(normalizeCancel(raw)).status, 'OUTCOME_UNKNOWN');
});

test('AC-SHP-06-04: a carrier call that hangs or throws resolves to the unknown outcome', async () => {
  const fallback = { kind: 'OUTCOME_UNKNOWN' } as const;
  const hung = await within(
    settle(() => new Promise(() => {}), normalizeCancel, fallback),
    10
  );
  assert.equal(hung, EXPIRED);
  const thrown = await settle(() => Promise.reject(new Error('x')), normalizeCancel, fallback);
  assert.equal(thrown, fallback);
});

test('AC-SHP-06-04: reconciliation reads the carrier state before any resend', async () => {
  const calls: string[] = [];
  const gateway = (state: unknown, lookup = true): CarrierCancelGateway => ({
    supportsCancel: () => true,
    supportsLookup: () => lookup,
    cancel: () => (calls.push('cancel'), Promise.resolve({ kind: 'SUCCEEDED' })),
    lookup: () => (calls.push('lookup'), Promise.resolve(state)),
  });
  const request: CarrierCancelRequest = Object.freeze({
    merchant_id: 'm',
    carrier_account_id: 'a',
    carrier_code: 'GHN',
    environment: 'sandbox',
    tracking_code: 'T',
    client_reference: 'r',
  });
  const run = (g: CarrierCancelGateway, blocked: object | null = null) =>
    (
      new ShipmentCancelService({} as never, {} as never, {} as never, g) as unknown as {
        reconcile(
          r: CarrierCancelRequest,
          b: object | null,
          s: AbortSignal
        ): Promise<{ kind: string }>;
      }
    ).reconcile(request, blocked, new AbortController().signal);
  assert.equal((await run(gateway({ kind: 'CANCELLED' }))).kind, 'SUCCEEDED');
  assert.deepEqual(calls.splice(0), ['lookup']);
  assert.equal((await run(gateway({ kind: 'ACTIVE' }))).kind, 'SUCCEEDED');
  assert.deepEqual(calls.splice(0), ['lookup', 'cancel']);
  assert.equal((await run(gateway({ kind: 'weird' }))).kind, 'OUTCOME_UNKNOWN');
  assert.deepEqual(calls.splice(0), ['lookup']);
  assert.equal((await run(gateway({ kind: 'CANCELLED' }, false))).kind, 'OUTCOME_UNKNOWN');
  assert.deepEqual(calls.splice(0), []);
  // Past pickup (or capability withdrawn) a live carrier state closes the request without a resend.
  const past = { kind: 'REJECTED', failure_code: 'CARRIER_REJECTED' };
  assert.equal(await run(gateway({ kind: 'ACTIVE' }), past), past);
  assert.deepEqual(calls.splice(0), ['lookup']);
});

test('the migration CHECK lists equal the TypeScript unions', () => {
  const sql = readFileSync(
    join(
      __dirname,
      '../../../../prisma/migrations/20261204021500_feat_shp_06_shipment_cancel_requests/migration.sql'
    ),
    'utf8'
  );
  const list = (column: string) => {
    const match = new RegExp(`"${column}" IN \\(([^)]*)\\)\\)`).exec(sql.replace(/\s+/g, ' '));
    assert.ok(match, column);
    return [...match[1].matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]);
  };
  assert.deepEqual(list('reason_code'), [...REASON_CODES]);
  assert.deepEqual(list('status'), [...CANCEL_STATUSES]);
  assert.deepEqual(list('failure_code'), [...FAILURE_CODES]);
});
