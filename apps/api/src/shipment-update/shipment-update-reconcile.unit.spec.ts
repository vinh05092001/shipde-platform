import { strict as assert } from 'node:assert';
import { describe, it } from 'node:test';
import type { ShipmentUpdateCommand } from '@prisma/client';
import { RECONCILE_WINDOW_MS } from '../shipment-create/shipment-create-policy';
import type { DraftContent } from '../shipment-drafts/shipment-draft-input';
import { normalizeUpdateLookup } from './carrier-update-gateway';
import { updateView } from './shipment-update-policy';
import { needsUpdateReconcile, reconcileStep, stepResult } from './shipment-update-reconcile';

const ID = '6f1c2a5e-0b1d-4c55-9a4f-2d7e8b9c0a11';
const SENT = new Date('2026-12-06T10:00:00Z');
const INSIDE = SENT.getTime() + 1000;
const PAST = SENT.getTime() + RECONCILE_WINDOW_MS + 1000;
const before: DraftContent = {
  weight_gram: 500,
  length_cm: null,
  width_cm: null,
  height_cm: null,
  declared_value_vnd: 0,
  cod_vnd: 300000,
  fee_payer: 'SHOP',
  note: null,
};
const after: DraftContent = { ...before, weight_gram: 900, note: 'Gọi trước' };
const changed = ['weight_gram', 'note'];
const found = (content: object, fee_vnd: unknown = null) =>
  normalizeUpdateLookup({ kind: 'FOUND', content, fee_vnd });

function command(over: Partial<ShipmentUpdateCommand>): ShipmentUpdateCommand {
  return {
    id: ID,
    merchant_id: ID,
    draft_id: ID,
    base_version: 1,
    new_version: 2,
    idempotency_key: 'k'.repeat(16),
    request_hash: '0'.repeat(64),
    status: 'UPDATE_OUTCOME_UNKNOWN',
    changed_fields: changed,
    price_affecting: true,
    fee_vnd: null,
    failure_code: null,
    manual_reconciliation: false,
    created_by: ID,
    created_at: SENT,
    updated_at: SENT,
    ...over,
  };
}

describe('FEAT-SHP-05 A2 reconcile decision (AC-SHP-05-09)', () => {
  it('settles from the carrier state on the changed fields only', () => {
    const step = (lookup: ReturnType<typeof found> | null, now = PAST) =>
      reconcileStep(lookup, changed, before, after, SENT, now).step;
    // The new values: applied, even inside the window; an unrelated field may differ.
    assert.equal(step(found({ ...after, cod_vnd: 1 }), INSIDE), 'APPLIED');
    // The old values: not applied only once the window has passed.
    assert.equal(step(found(before), INSIDE), 'WAIT');
    assert.equal(step(found(before)), 'NOT_APPLIED');
    // A mix, a value matching neither, or a changed field the carrier did not report: a person.
    assert.equal(step(found({ ...before, note: 'Gọi trước' })), 'MANUAL');
    assert.equal(step(found({ ...after, weight_gram: 700 })), 'MANUAL');
    assert.equal(step(found({ weight_gram: 900 })), 'MANUAL');
    // Unanswered waits for the next tick; no lookup at all is a person.
    assert.equal(step({ kind: 'UNKNOWN' }), 'WAIT');
    assert.equal(step(null), 'MANUAL');
  });

  it('FEAT-CAR-10 D11: a cleared note read back as "" counts as applied', () => {
    const cleared: DraftContent = { ...before, note: 'Gọi trước' };
    const step = (note: string | null) =>
      reconcileStep(found({ note }), ['note'], cleared, before, SENT, INSIDE).step;
    assert.equal(step(''), 'APPLIED');
    assert.equal(step(null), 'APPLIED');
    assert.equal(step('Gọi trước'), 'WAIT');
    assert.equal(step('other'), 'MANUAL');
  });

  it('reads a lookup answer once and never trusts a malformed field or fee', () => {
    assert.deepEqual(found({ weight_gram: 900, note: null }, 41000), {
      kind: 'FOUND',
      content: { weight_gram: 900, note: null },
      fee_vnd: 41000,
    });
    for (const content of [{ weight_gram: 1.5 }, { cod_vnd: -1 }, { fee_payer: 'X' }, { note: 3 }])
      assert.deepEqual(found(content), { kind: 'UNKNOWN' });
    assert.deepEqual(normalizeUpdateLookup({ kind: 'FOUND' }), { kind: 'UNKNOWN' });
    assert.deepEqual(normalizeUpdateLookup(null), { kind: 'UNKNOWN' });
    assert.equal((found({}, 2 ** 53) as { fee_vnd: unknown }).fee_vnd, null);
    assert.ok(Object.isFrozen(found({ note: null })));
  });

  it('records an applied update under the A1 fee rule and a not-applied one as failed', () => {
    assert.deepEqual(stepResult({ step: 'APPLIED', fee_vnd: 41000 }, true), {
      status: 'UPDATED',
      fee_vnd: 41000n,
      failure_code: null,
    });
    assert.equal(stepResult({ step: 'APPLIED', fee_vnd: 41000 }, false).fee_vnd, null);
    assert.deepEqual(stepResult({ step: 'NOT_APPLIED' }, true), {
      status: 'UPDATE_FAILED',
      fee_vnd: null,
      failure_code: 'UPDATE_NOT_APPLIED',
    });
  });

  it('picks unknown and abandoned commands, and says who settles them', () => {
    const lease = SENT.getTime() + 60_000;
    assert.equal(needsUpdateReconcile(command({}), INSIDE), true);
    assert.equal(needsUpdateReconcile(command({ manual_reconciliation: true }), PAST), false);
    assert.equal(needsUpdateReconcile(command({ status: 'UPDATING' }), lease - 1), false);
    assert.equal(needsUpdateReconcile(command({ status: 'UPDATING' }), lease), true);
    assert.equal(needsUpdateReconcile(command({ status: 'UPDATED' }), PAST), false);
    const next = (over: Partial<ShipmentUpdateCommand>, now = INSIDE) =>
      updateView(command(over), now).next_action;
    assert.equal(next({}), 'REMOTE_RECONCILIATION');
    assert.equal(next({ manual_reconciliation: true }), 'MANUAL_RECONCILIATION');
    assert.equal(next({ status: 'UPDATING' }, lease), 'REMOTE_RECONCILIATION');
    const failed = updateView(
      command({ status: 'UPDATE_FAILED', failure_code: 'UPDATE_NOT_APPLIED' })
    );
    assert.deepEqual([failed.failure_code, failed.next_action], ['UPDATE_NOT_APPLIED', null]);
  });
});
