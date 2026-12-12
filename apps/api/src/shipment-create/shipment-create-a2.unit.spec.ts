import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { ShipmentCreateCommand } from '@prisma/client';
import { validateNotificationEnvelope } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { UNASSIGNED, createUnknownEnvelope } from './shipment-create-notify';
import { manualDecision, manualResult, manualSettleInput } from './shipment-create-manual';
import { backgroundAction } from './shipment-create-reconciler';
import { commandView } from './shipment-create-policy';
import { shipmentData } from './shipment-materialise';

const ID = '0c7e5d4a-3b2c-4d1e-8f9a-1b2c3d4e5f60';
const SHOP = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';

function command(over: Partial<ShipmentCreateCommand> = {}): ShipmentCreateCommand {
  return {
    id: ID,
    merchant_id: SHOP,
    draft_id: SHOP,
    draft_version: 1,
    quote_snapshot_id: null,
    carrier_account_id: SHOP,
    idempotency_key: 'k'.repeat(16),
    request_hash: '0'.repeat(64),
    status: 'CREATE_OUTCOME_UNKNOWN',
    attempt: 1,
    claimed_at: new Date(0),
    manual_reconciliation: true,
    waybill_code: null,
    failure_code: null,
    shipment_id: null,
    created_by: SHOP,
    created_at: new Date(0),
    updated_at: new Date(0),
    ...over,
  };
}

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    return error.code;
  }
  return 'NONE';
}

function fieldCodes(run: () => unknown): string[] {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    return (error.fields ?? []).map((f) => `${f.field}:${f.code}`).sort();
  }
  return [];
}

describe('FEAT-SHP-02 A2 (AC-SHP-02-09)', () => {
  it('materialises a created command as a shipment of the booked version under the order scope', () => {
    const order = { id: ID, order_code: 'DH-1', branch_id: 'B1', warehouse_id: 'W1' };
    const content = {
      weight_gram: 500,
      length_cm: null,
      width_cm: null,
      height_cm: null,
      declared_value_vnd: 250000,
      cod_vnd: 300000,
      fee_payer: 'SHOP' as const,
      note: 'not copied',
    };
    const row = shipmentData(command(), order, 'GHN', 'ghn-12.ab', content, null);
    assert.deepEqual(row, {
      merchant_id: SHOP,
      branch_id: 'B1',
      warehouse_id: 'W1',
      order_id: ID,
      order_code: 'DH-1',
      carrier_code: 'GHN',
      carrier_account_id: SHOP,
      tracking_code: 'GHN-12.AB',
      declared_weight_g: 500,
      cod_amount: 300000n,
      last_modified_by: 'system',
    });
    const boxed = { ...content, length_cm: 10, width_cm: 20, height_cm: 30 };
    const withBox = shipmentData(command(), order, 'GHN', 'X1', boxed, ID);
    assert.deepEqual(withBox.dimensions, { length: 10, width: 20, height: 30 });
    assert.equal(withBox.last_modified_by, ID);
    assert.equal(commandView(command({ shipment_id: ID })).shipment_id, ID);
  });

  it('accepts a manual settle only with a waybill for CREATED and none for NOT_CREATED', () => {
    assert.deepEqual(manualSettleInput({ attempt: 2, outcome: 'CREATED', waybill_code: 'GHN1' }), {
      attempt: 2,
      outcome: 'CREATED',
      waybill_code: 'GHN1',
    });
    assert.deepEqual(manualSettleInput({ attempt: 1, outcome: 'NOT_CREATED' }).waybill_code, null);
    assert.deepEqual(
      fieldCodes(() => manualSettleInput({ attempt: 1, outcome: 'CREATED' })),
      ['waybill_code:INVALID']
    );
    assert.deepEqual(
      fieldCodes(() =>
        manualSettleInput({ attempt: 4, outcome: 'NOT_CREATED', waybill_code: 'A' })
      ),
      ['attempt:INVALID', 'waybill_code:INVALID']
    );
    assert.deepEqual(
      fieldCodes(() => manualSettleInput({ attempt: 1.5, outcome: 'MAYBE', note: 'x' })),
      ['attempt:INVALID', 'note:UNKNOWN_FIELD', 'outcome:INVALID']
    );
    assert.deepEqual(
      fieldCodes(() => manualSettleInput([])),
      ['body:INVALID']
    );
  });

  it('settles only a command that waits for a person, at the attempt shown; a repeat replays', () => {
    const created = { attempt: 1, outcome: 'CREATED' as const, waybill_code: 'GHN1' };
    const notCreated = { attempt: 1, outcome: 'NOT_CREATED' as const, waybill_code: null };
    assert.equal(manualDecision(command(), created), 'SETTLE');
    assert.deepEqual(manualResult(notCreated), {
      status: 'CREATE_FAILED',
      waybill_code: null,
      failure_code: 'CONFIRMED_NOT_CREATED',
    });
    const done = command({ status: 'CREATED', waybill_code: 'GHN1', manual_reconciliation: false });
    assert.equal(manualDecision(done, created), 'REPLAY');
    assert.equal(
      code(() => manualDecision(done, { ...created, waybill_code: 'OTHER' })),
      'RECONCILIATION_NOT_REQUIRED'
    );
    assert.equal(
      code(() => manualDecision(command({ manual_reconciliation: false }), created)),
      'RECONCILIATION_NOT_REQUIRED'
    );
    assert.equal(
      code(() =>
        manualDecision(command({ status: 'CREATING', manual_reconciliation: false }), notCreated)
      ),
      'RECONCILIATION_NOT_REQUIRED'
    );
    assert.equal(
      code(() => manualDecision(command({ attempt: 2 }), created)),
      'VERSION_CONFLICT'
    );
  });

  it('the background reconciler confirms or hands over, and never sends a create', () => {
    assert.equal(backgroundAction({ step: 'CREATED', waybill_code: 'GHN1' }), 'CREATED');
    assert.equal(backgroundAction({ step: 'MANUAL' }), 'MANUAL');
    assert.equal(backgroundAction({ step: 'WAIT' }), 'KEEP');
    // A verified not-found past the window allows a retry only through an operator's replay.
    assert.equal(backgroundAction({ step: 'RETRY' }), 'KEEP');
  });

  it('builds one valid create_unknown notice per attempt, scoped to the order origin', () => {
    const at = new Date('2026-12-04T10:00:00Z');
    const first = createUnknownEnvelope(command(), { branch_id: 'B1', warehouse_id: 'W1' }, at);
    const check = validateNotificationEnvelope(first);
    assert.ok(check.valid, check.error);
    assert.equal(first.event, 'EVT-COM-09-05');
    assert.deepEqual(first.source, {
      type: 'shipment_create_command',
      id: ID,
      branch_id: 'B1',
      warehouse_id: 'W1',
      carrier_account_id: SHOP,
    });
    const second = createUnknownEnvelope(
      command({ attempt: 2 }),
      { branch_id: null, warehouse_id: null },
      at
    );
    const again = validateNotificationEnvelope(second);
    assert.ok(again.valid, again.error);
    assert.notEqual(again.sourceFingerprint, check.sourceFingerprint);
    assert.deepEqual(
      [second.payload.branch_id, second.payload.warehouse_id, second.source.branch_id],
      [UNASSIGNED, UNASSIGNED, null]
    );
  });
});
