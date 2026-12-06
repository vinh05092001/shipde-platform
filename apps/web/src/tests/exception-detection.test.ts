import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  decodeExceptionDetection,
  decodeExceptionDetectionResponse,
} from '@/features/exception-detection/exception-detection-api';

const SHIPMENT_ID = '11111111-1111-4111-8111-111111111111';
const CASE_ID = '22222222-2222-4222-8222-222222222222';

describe('exception-detection-api', () => {
  it('decodes opened PICKUP_DELAY detection response and no-case eventless response', () => {
    const openedRes = decodeExceptionDetectionResponse({
      data: {
        shipment_id: SHIPMENT_ID,
        basis_status: 'PICKING',
        basis_occurred_at: '2026-12-04T08:00:00.000Z',
        case: {
          id: CASE_ID,
          exception_type: 'PICKUP_DELAY',
          status: 'OPEN',
          deadline_at: '2026-12-05T14:00:00.000Z',
          created_at: '2026-12-06T01:40:00.000Z',
        },
        opened: true,
      },
      meta: {
        correlation_id: 'corr-exc-01',
        evaluated_at: '2026-12-06T01:40:00.000Z',
      },
    });
    assert.equal(openedRes.data.opened, true);
    assert.equal(openedRes.data.case?.exception_type, 'PICKUP_DELAY');
    assert.equal(openedRes.correlationId, 'corr-exc-01');

    const noneRes = decodeExceptionDetection({
      shipment_id: SHIPMENT_ID,
      basis_status: null,
      basis_occurred_at: null,
      case: null,
      opened: false,
    });
    assert.equal(noneRes.case, null);
    assert.equal(noneRes.opened, false);
  });

  it('rejects inconsistent opened=true without case, mismatched basis fields, or unknown keys', () => {
    assert.throws(() =>
      decodeExceptionDetection({
        shipment_id: SHIPMENT_ID,
        basis_status: 'PICKING',
        basis_occurred_at: '2026-12-04T08:00:00.000Z',
        case: null,
        opened: true,
      })
    );
    assert.throws(() =>
      decodeExceptionDetection({
        shipment_id: SHIPMENT_ID,
        basis_status: null,
        basis_occurred_at: '2026-12-04T08:00:00.000Z',
        case: null,
        opened: false,
      })
    );
    assert.throws(() =>
      decodeExceptionDetectionResponse({
        data: {
          shipment_id: SHIPMENT_ID,
          basis_status: null,
          basis_occurred_at: null,
          case: null,
          opened: false,
          merchant_id: 'leak',
        },
        meta: {
          correlation_id: 'corr-exc-02',
          evaluated_at: '2026-12-06T01:40:00.000Z',
        },
      })
    );
  });
});
