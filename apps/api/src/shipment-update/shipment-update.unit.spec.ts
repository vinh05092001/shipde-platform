import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { ShipmentUpdateCommand } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { normalizeUpdate } from './carrier-update-gateway';
import {
  priceAffecting,
  requoteRequired,
  updateCommandInput,
  updateResult,
  updateView,
} from './shipment-update-policy';

const ID = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const NOW = Date.parse('2026-12-04T10:00:00Z');

function codes(run: () => unknown): Record<string, string> {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    assert.equal(error.code, 'VALIDATION_ERROR');
    return Object.fromEntries((error.fields ?? []).map((f) => [f.field, f.code]));
  }
  return assert.fail('expected VALIDATION_ERROR');
}

function command(over: Partial<ShipmentUpdateCommand>): ShipmentUpdateCommand {
  return {
    id: ID,
    merchant_id: ID,
    draft_id: ID,
    base_version: 1,
    new_version: 2,
    idempotency_key: 'k'.repeat(16),
    request_hash: '0'.repeat(64),
    status: 'UPDATED',
    changed_fields: ['weight_gram'],
    price_affecting: true,
    fee_vnd: null,
    failure_code: null,
    manual_reconciliation: false,
    created_by: ID,
    created_at: new Date(NOW),
    updated_at: new Date(NOW),
    ...over,
  };
}

describe('FEAT-SHP-05 update input (AC-SHP-05-02, AC-SHP-05-07)', () => {
  it('reads the draft fields plus confirm_requote', () => {
    const input = updateCommandInput({ version: 3, cod_vnd: 1000, confirm_requote: true });
    assert.deepEqual(input, { version: 3, changes: { cod_vnd: 1000 }, confirm_requote: true });
    assert.equal(updateCommandInput({ version: 1, note: 'x' }).confirm_requote, false);
  });

  it('lists every invalid field, fractions as NON_INTEGER_NUMBER, never a value', () => {
    assert.deepEqual(
      codes(() => updateCommandInput({ version: 1.5, weight_gram: 2.5, confirm_requote: 'yes' })),
      {
        version: 'NON_INTEGER_NUMBER',
        weight_gram: 'NON_INTEGER_NUMBER',
        confirm_requote: 'INVALID',
      }
    );
    assert.deepEqual(
      codes(() => updateCommandInput({ version: 1, confirm_requote: true })),
      {
        body: 'NO_CHANGES',
      }
    );
    assert.deepEqual(
      codes(() => updateCommandInput({ version: 1, waybill: 'X' })),
      {
        waybill: 'UNKNOWN_FIELD',
      }
    );
    assert.deepEqual(
      codes(() => updateCommandInput([])),
      { body: 'INVALID', version: 'INVALID' }
    );
  });
});

describe('FEAT-SHP-05 requote rule (AC-SHP-05-03)', () => {
  it('treats every field but the note as price-affecting', () => {
    assert.equal(priceAffecting(['note']), false);
    for (const name of ['weight_gram', 'length_cm', 'cod_vnd', 'declared_value_vnd', 'fee_payer'])
      assert.equal(priceAffecting(['note', name]), true, name);
  });

  it('refuses an unconfirmed price-affecting change with the fields that need a requote', () => {
    try {
      requoteRequired(['note', 'cod_vnd']);
      assert.fail('expected REQUOTE_REQUIRED');
    } catch (error) {
      assert.ok(error instanceof CanonicalApiException);
      assert.equal(error.getStatus(), 409);
      assert.equal(error.code, 'REQUOTE_REQUIRED');
      assert.deepEqual(error.extra, { price_affecting_fields: ['cod_vnd'] });
    }
  });

  it('keeps a carrier fee only for an applied price-affecting change, never a malformed one', () => {
    const ok = normalizeUpdate({ kind: 'SUCCEEDED', fee_vnd: 32000 });
    assert.deepEqual(updateResult(ok, true), {
      status: 'UPDATED',
      fee_vnd: 32000n,
      failure_code: null,
    });
    assert.equal(updateResult(ok, false).fee_vnd, null);
    for (const fee of [1.5, -1, '32000', 2 ** 53, undefined])
      assert.equal(
        updateResult(normalizeUpdate({ kind: 'SUCCEEDED', fee_vnd: fee }), true).fee_vnd,
        null
      );
  });
});

describe('FEAT-SHP-05 carrier outcomes (AC-SHP-05-04, AC-SHP-05-05)', () => {
  it('normalises an answer once; anything unrecognised is an unknown outcome', () => {
    assert.deepEqual(normalizeUpdate({ kind: 'REJECTED', failure_code: 'NOPE' }), {
      kind: 'REJECTED',
      failure_code: 'CARRIER_REJECTED',
    });
    assert.deepEqual(normalizeUpdate({ kind: 'NOT_SENT', failure_code: 'CARRIER_UNAVAILABLE' }), {
      kind: 'NOT_SENT',
      failure_code: 'CARRIER_UNAVAILABLE',
    });
    for (const raw of [undefined, null, 'SUCCEEDED', { kind: 'NOT_SENT' }, { kind: 'DONE' }])
      assert.deepEqual(normalizeUpdate(raw), { kind: 'OUTCOME_UNKNOWN' });
    assert.equal(updateResult({ kind: 'OUTCOME_UNKNOWN' }, true).status, 'UPDATE_OUTCOME_UNKNOWN');
  });

  it('derives requote status and next action from the stored command', () => {
    const view = (over: Partial<ShipmentUpdateCommand>, now = NOW) =>
      updateView(command(over), now);
    assert.deepEqual(
      [view({ fee_vnd: 32000n }).requote_status, view({ fee_vnd: 32000n }).fee_vnd],
      ['REQUOTED', 32000]
    );
    assert.deepEqual(
      [view({}).requote_status, view({}).next_action],
      ['REQUOTE_REQUIRED', 'REQUOTE']
    );
    const note = view({ changed_fields: ['note'], price_affecting: false });
    assert.deepEqual([note.requote_status, note.next_action], ['NOT_NEEDED', null]);
    assert.equal(view({ status: 'UPDATING' }).requote_status, 'PENDING');
    assert.equal(view({ status: 'UPDATING' }).next_action, 'WAIT_FOR_RESULT');
    assert.equal(view({ status: 'UPDATING' }, NOW + 60_000).next_action, 'REMOTE_RECONCILIATION');
    const unknown = { status: 'UPDATE_OUTCOME_UNKNOWN', manual_reconciliation: true };
    assert.equal(view(unknown).next_action, 'MANUAL_RECONCILIATION');
    assert.throws(() => view({ fee_vnd: 2n ** 53n }), /fee out of range/);
  });
});
