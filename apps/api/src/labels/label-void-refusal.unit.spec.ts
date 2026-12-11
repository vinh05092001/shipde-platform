import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { labelValidity, type Waybill } from './label-validity';
import { assertLabelValid } from './label-view';

const WAYBILL: Waybill = { carrier_code: 'GHN', tracking_code: 'GHN1' };

function refusal(run: () => void) {
  try {
    run();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const body = err.getResponse() as {
      error: { code: string; fields: Array<{ field: string; code: string }> };
    };
    return [
      err.getStatus(),
      body.error.code,
      ...body.error.fields.map((f) => `${f.field}:${f.code}`),
    ];
  }
  return null;
}

test('AC-LBL-03-06 the void rule decides the label refusal code; a valid label passes', () => {
  const at = (reason: string) => [{ ...WAYBILL, reason }];
  const check = (
    statuses: Array<'PICKING' | 'CANCELLED' | 'DRAFT'>,
    voids: ReturnType<typeof at>
  ) => refusal(() => assertLabelValid(labelValidity(statuses, WAYBILL, voids)));
  assert.deepEqual(check(['PICKING'], at('CARRIER_SWITCHED')), [
    409,
    'LABEL_NOT_AVAILABLE',
    'status:CARRIER_SWITCHED',
  ]);
  assert.deepEqual(check(['PICKING'], at('SHIPMENT_CANCELLED')), [
    409,
    'LABEL_NOT_AVAILABLE',
    'status:CANCELLED',
  ]);
  // A cancelled status wins over a switch void; an unknown stored reason still refuses (fail closed).
  assert.deepEqual(check(['CANCELLED'], at('CARRIER_SWITCHED'))?.[2], 'status:CANCELLED');
  assert.deepEqual(check(['PICKING'], at('LATER_REASON'))?.[2], 'status:CANCELLED');
  assert.equal(check(['PICKING'], []), null);
  assert.equal(
    check(['PICKING'], [{ ...WAYBILL, tracking_code: 'GHN0', reason: 'CARRIER_SWITCHED' }]),
    null
  );
  assert.equal(check(['DRAFT'], []), null);
  assert.deepEqual(
    refusal(() =>
      assertLabelValid(labelValidity(['DRAFT'], { ...WAYBILL, tracking_code: '' }, []))
    ),
    [409, 'LABEL_NOT_AVAILABLE', 'status:NOT_CREATED']
  );
});
