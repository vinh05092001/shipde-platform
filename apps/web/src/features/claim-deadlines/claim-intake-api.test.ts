import assert from 'node:assert/strict';
import { test } from 'node:test';
import { decodeIntake, initialClaimCategory, type Intake, intakeBody } from './claim-intake-api';

const shipment = '00000000-0000-4000-8000-000000000001';
const id = '00000000-0000-4000-8000-000000000002';
const sent: Intake = { shipment_id: shipment, claim_type: 'LOST', requested_amount_vnd: 1500 };
const data = { ...sent, id, carrier_code: 'GHN', status: 'DRAFT', deadline_at: null };
const meta = { correlation_id: 'intake-1', replayed: false };

test('decodes only the matching claim and permits an already-progressed replay', () => {
  assert.equal(decodeIntake({ data, meta }, sent, 'GHN'), id);
  assert.equal(
    decodeIntake(
      { data: { ...data, status: 'SUBMITTED' }, meta: { ...meta, replayed: true } },
      sent,
      'GHN'
    ),
    id
  );
  for (const wrong of [
    { id: 'invalid' },
    { shipment_id: id },
    { carrier_code: 'JT' },
    { claim_type: 'DAMAGED' },
    { requested_amount_vnd: 1499 },
    { requested_amount_vnd: '1500' },
    { status: 'SUBMITTED' },
    { deadline_at: 'today' },
    { extra: true },
  ])
    assert.equal(decodeIntake({ data: { ...data, ...wrong }, meta }, sent, 'GHN'), null);
  assert.equal(decodeIntake({ data, meta: { correlation_id: 'intake-1' } }, sent, 'GHN'), null);
});

test('suggests only the tracked loss or damage category and requires a choice otherwise', () => {
  assert.equal(initialClaimCategory('LOST'), 'LOST');
  assert.equal(initialClaimCategory('DAMAGED'), 'DAMAGED');
  assert.equal(initialClaimCategory('DELIVERED'), null);
  assert.deepEqual(intakeBody(shipment, null, '1500', '', '', []), {
    message: 'Chọn loại khiếu nại.',
  });
});
