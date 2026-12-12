import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { ShipmentCreateCommand } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { jsonProblem, rewriteDraftPath } from '../shipment-drafts/shipment-draft-body-parser';
import { ShipmentCreateService } from './shipment-create.service';
import { normalizeCreate, normalizeLookup, withDeadline } from './carrier-create-gateway';
import {
  CLAIM_LEASE_MS,
  RECONCILE_WINDOW_MS,
  commandView,
  createCommandInput,
  createResult,
  needsReconcile,
  reconcileStep,
} from './shipment-create-policy';

const ACCOUNT = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const NOW = Date.parse('2026-12-03T10:00:00Z');
const ago = (ms: number) => new Date(NOW - ms);

function fields(run: () => unknown): string[] {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    assert.equal(error.code, 'VALIDATION_ERROR');
    return (error.fields ?? []).map((f) => f.field).sort();
  }
  return assert.fail('expected VALIDATION_ERROR');
}

function command(over: Partial<ShipmentCreateCommand>): ShipmentCreateCommand {
  return {
    id: '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60',
    merchant_id: ACCOUNT,
    draft_id: ACCOUNT,
    draft_version: 1,
    quote_snapshot_id: null,
    carrier_account_id: ACCOUNT,
    idempotency_key: 'k'.repeat(16),
    request_hash: '0'.repeat(64),
    status: 'CREATING',
    attempt: 1,
    claimed_at: ago(0),
    manual_reconciliation: false,
    shipment_id: null,
    waybill_code: null,
    failure_code: null,
    created_by: ACCOUNT,
    created_at: ago(0),
    updated_at: ago(0),
    ...over,
  };
}

describe('FEAT-SHP-02 create command input (AC-SHP-02-02, AC-SHP-02-08)', () => {
  it('accepts the booked version and an account id, and lists every invalid field', () => {
    assert.deepEqual(
      createCommandInput({ version: 2, carrier_account_id: ACCOUNT.toUpperCase() }),
      {
        version: 2,
        carrier_account_id: ACCOUNT,
      }
    );
    assert.deepEqual(
      fields(() => createCommandInput({ version: 1.5, carrier_account_id: 'x', extra: 1 })),
      ['carrier_account_id', 'extra', 'version']
    );
    assert.deepEqual(
      fields(() => createCommandInput([])),
      ['body']
    );
  });

  it('reports a fractional version as NON_INTEGER_NUMBER (AC-SHP-02-08)', () => {
    try {
      createCommandInput({ version: 1.5, carrier_account_id: ACCOUNT });
      assert.fail('expected VALIDATION_ERROR');
    } catch (error) {
      assert.ok(error instanceof CanonicalApiException);
      assert.deepEqual(
        (error.fields ?? []).map((f) => [f.field, f.code]),
        [['version', 'NON_INTEGER_NUMBER']]
      );
    }
  });

  it('refuses repeated keys and non-integer number literals that JSON.parse would hide', () => {
    assert.equal(jsonProblem('{"version":1,"version":2}'), 'duplicate_key');
    assert.equal(jsonProblem('{"version":1.0000000000000001}'), 'non_integer_number');
    assert.equal(jsonProblem('{"cod_vnd":1e3}'), 'non_integer_number');
    // A literal that stays fractional is left to field validation, which lists it with the rest.
    assert.equal(jsonProblem('{"cod_vnd":1.5,"length_cm":3}'), null);
    assert.equal(jsonProblem('{"a":{"b":1},"c":[{"b":-2}],"note":"x\\",\\"a\\":1.5"}'), null);
    assert.equal(jsonProblem('{"a":{"b":1,"b":2}}'), 'duplicate_key');
  });

  it('turns an undecodable draft id into a fixed unknown id, leaving others untouched', () => {
    assert.equal(
      rewriteDraftPath('/api/v1/shipment-drafts/%FF/create'),
      '/api/v1/shipment-drafts/invalid/create'
    );
    assert.equal(
      rewriteDraftPath(`/api/v1/shipment-drafts/${ACCOUNT}`),
      `/api/v1/shipment-drafts/${ACCOUNT}`
    );
  });
});

describe('FEAT-SHP-02 carrier outcomes (AC-SHP-02-03, AC-SHP-02-04)', () => {
  it('trusts a success only with a well-formed waybill; anything else may have happened', () => {
    assert.deepEqual(normalizeCreate({ kind: 'SUCCEEDED', waybill_code: 'GHN123' }), {
      kind: 'SUCCEEDED',
      waybill_code: 'GHN123',
    });
    for (const raw of [
      { kind: 'SUCCEEDED' },
      { kind: 'SUCCEEDED', waybill_code: ' x' },
      null,
      'ok',
    ])
      assert.deepEqual(normalizeCreate(raw), { kind: 'OUTCOME_UNKNOWN' });
    assert.deepEqual(normalizeCreate({ kind: 'REJECTED', failure_code: 'odd' }), {
      kind: 'REJECTED',
      failure_code: 'CARRIER_REJECTED',
    });
    assert.deepEqual(normalizeLookup({ kind: 'FOUND' }), { kind: 'UNKNOWN' });
    assert.equal(createResult({ kind: 'OUTCOME_UNKNOWN' }).status, 'CREATE_OUTCOME_UNKNOWN');
  });

  it('resolves a throw or an expired deadline to the unknown outcome', async () => {
    const unknown = { kind: 'OUTCOME_UNKNOWN' } as const;
    const thrown = await withDeadline(
      () => Promise.reject(new Error('reset')),
      normalizeCreate,
      unknown
    );
    assert.deepEqual(thrown, unknown);
    const slow = await withDeadline(
      () =>
        new Promise((resolve) =>
          setTimeout(() => resolve({ kind: 'SUCCEEDED', waybill_code: 'A1' }), 200)
        ),
      normalizeCreate,
      unknown,
      10
    );
    assert.deepEqual(slow, unknown);
  });
});

describe('FEAT-SHP-02 reconcile before retry (AC-SHP-02-03)', () => {
  it('follows the create-command decision table and never retries blindly', () => {
    const found = { kind: 'FOUND', waybill_code: 'W1' } as const;
    const missing = { kind: 'NOT_FOUND' } as const;
    assert.deepEqual(reconcileStep(found, 1, ago(0), NOW), { step: 'CREATED', waybill_code: 'W1' });
    assert.deepEqual(reconcileStep({ kind: 'UNKNOWN' }, 1, ago(RECONCILE_WINDOW_MS), NOW), {
      step: 'WAIT',
    });
    assert.deepEqual(reconcileStep(missing, 1, ago(RECONCILE_WINDOW_MS - 1), NOW), {
      step: 'WAIT',
    });
    assert.deepEqual(reconcileStep(missing, 1, ago(RECONCILE_WINDOW_MS), NOW), { step: 'RETRY' });
    assert.deepEqual(reconcileStep(missing, 3, ago(RECONCILE_WINDOW_MS), NOW), { step: 'MANUAL' });
    assert.deepEqual(reconcileStep(missing, 3, ago(1), NOW), { step: 'WAIT' });
    assert.deepEqual(reconcileStep(null, 1, ago(RECONCILE_WINDOW_MS), NOW), { step: 'MANUAL' });
    // FEAT-CAR-10 D10: a lookup the account can never make stops for a person at once.
    const never = normalizeLookup({ kind: 'UNSUPPORTED' });
    assert.deepEqual(never, { kind: 'UNSUPPORTED' });
    assert.deepEqual(reconcileStep(never, 1, ago(0), NOW), { step: 'MANUAL' });
  });

  it('reconciles an unknown or abandoned attempt, never a running, settled or manual one', () => {
    assert.equal(needsReconcile(command({}), NOW), false);
    assert.equal(needsReconcile(command({ claimed_at: ago(CLAIM_LEASE_MS) }), NOW), true);
    assert.equal(needsReconcile(command({ status: 'CREATE_OUTCOME_UNKNOWN' }), NOW), true);
    const manual = command({ status: 'CREATE_OUTCOME_UNKNOWN', manual_reconciliation: true });
    assert.equal(needsReconcile(manual, NOW), false);
    assert.equal(commandView(manual).next_action, 'MANUAL_RECONCILIATION');
    assert.equal(needsReconcile(command({ status: 'CREATED', waybill_code: 'W' }), NOW), false);
    assert.match(commandView(command({})).client_reference, /^SD[0-9A-F]{32}$/);
  });
});

describe('FEAT-SHP-02 replay dispatch (D5)', () => {
  // The claim decides, with the account grant, whether a replay reconciles; the lease may expire
  // between that snapshot and dispatch, and an unauthorised replay must still not reach the carrier.
  it('reconciles a replay only when its claim authorised it, not on a later clock read', async () => {
    const db = { extended: { $transaction: (run: (tx: unknown) => unknown) => run({}) } };
    const none = {} as never;
    const svc = new ShipmentCreateService(db as never, none, none, none, none);
    const stale = command({ claimed_at: new Date(Date.now() - CLAIM_LEASE_MS - 1_000) });
    let reconciled = 0;
    const internals = svc as unknown as Record<string, unknown>;
    internals.reconcile = async (c: ShipmentCreateCommand) => (reconciled++, c);
    internals.claim = async () => ({ command: stale, reconcile: false });
    const actor = { userId: ACCOUNT, merchantId: ACCOUNT } as never;
    const draft = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f61';
    const body = { version: 1, carrier_account_id: ACCOUNT };
    await svc.create(actor, draft, body, 'k'.repeat(16), 'cid');
    assert.equal(reconciled, 0);
    internals.claim = async () => ({ command: stale, reconcile: true });
    await svc.create(actor, draft, body, 'k'.repeat(16), 'cid');
    assert.equal(reconciled, 1);
  });
});
