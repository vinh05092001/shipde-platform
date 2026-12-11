import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeTracking } from '../features/tracking/tracking-api';
import {
  buildWaybillLookupQuery,
  decodeTrackingEventPageResponse,
  decodeWaybillTrackingResponse,
  normalizeWaybillCode,
  WaybillTrackingError,
} from '../features/waybill-tracking/waybill-tracking-api';

const SHIPMENT_ID = '11111111-1111-4111-8111-111111111111';
const ORDER_ID = '22222222-2222-4222-8222-222222222222';
const EVENT_1 = '33333333-3333-4333-8333-333333333333';
const EVENT_2 = '44444444-4444-4444-8444-444444444444';

const TRACKING_PAYLOAD = {
  data: {
    shipment_id: SHIPMENT_ID,
    order_id: ORDER_ID,
    carrier_code: 'GHN',
    tracking_code: 'GHN-2026-001',
    current_status: 'IN_TRANSIT',
    current_status_source: 'EVENT',
    current_status_at: '2026-12-06T01:00:00Z',
    recorded_status: 'IN_TRANSIT',
    freshness: {
      state: 'FRESH',
      last_received_at: '2026-12-06T01:05:00Z',
      stale_after_hours: 24,
    },
    events: [
      {
        id: EVENT_1,
        raw_status: 'transporting',
        normalized_status: 'IN_TRANSIT',
        occurred_at: '2026-12-06T01:00:00Z',
        received_at: '2026-12-06T01:05:00Z',
        source: 'WEBHOOK',
      },
    ],
    events_total: 2,
    events_truncated: true,
  },
  meta: {
    correlation_id: 'corr-trk-1',
    evaluated_at: '2026-12-06T02:00:00Z',
  },
};

describe('normalizeWaybillCode & buildWaybillLookupQuery', () => {
  it('strips whitespace, normalizes NFC and uppercases the waybill code', () => {
    assert.equal(normalizeWaybillCode(' ghn - 2026_001.a '), 'GHN-2026_001.A');
    const built = buildWaybillLookupQuery({ waybill: ' ghn-2026-001 ', carrier: 'GHN' });
    assert.deepEqual(built, {
      query: { waybill: 'GHN-2026-001', carrier: 'GHN' },
    });
  });

  it('rejects empty, invalid-character, >128-char waybills and unknown carriers', () => {
    assert.equal('error' in buildWaybillLookupQuery({ waybill: '   ', carrier: '' }), true);
    assert.equal('error' in buildWaybillLookupQuery({ waybill: 'GHN/001', carrier: '' }), true);
    assert.equal(
      'error' in buildWaybillLookupQuery({ waybill: 'A'.repeat(129), carrier: '' }),
      true
    );
    assert.equal(
      'error' in buildWaybillLookupQuery({ waybill: 'GHN-001', carrier: 'UNKNOWN' }),
      true
    );
  });
});

describe('decodeWaybillTrackingResponse', () => {
  it('decodes a valid response matching waybill and optional carrier', () => {
    const decoded = decodeWaybillTrackingResponse(TRACKING_PAYLOAD, {
      waybill: 'GHN-2026-001',
      carrier: 'GHN',
    });
    assert.ok(decoded !== null);
    assert.equal(decoded.tracking.shipment_id, SHIPMENT_ID);
    assert.equal(decoded.tracking.events_truncated, true);
  });

  it('accepts the precise failed-delivery view but rejects it as a recorded shipment state', () => {
    const query = { waybill: 'GHN-2026-001', carrier: 'GHN' } as const;
    const data = { ...TRACKING_PAYLOAD.data, current_status: 'DELIVERY_FAILED' };
    assert.equal(decodeTracking(data, SHIPMENT_ID)?.current_status, 'DELIVERY_FAILED');
    assert.equal(
      decodeWaybillTrackingResponse({ ...TRACKING_PAYLOAD, data }, query)?.tracking.current_status,
      'DELIVERY_FAILED'
    );
    const invalid = { ...data, recorded_status: 'DELIVERY_FAILED' };
    assert.equal(decodeTracking(invalid, SHIPMENT_ID), null);
    assert.equal(
      decodeWaybillTrackingResponse({ ...TRACKING_PAYLOAD, data: invalid }, query),
      null
    );
  });

  it('rejects mismatched waybill, mismatched carrier filter, or inconsistent truncation flag', () => {
    assert.equal(
      decodeWaybillTrackingResponse(TRACKING_PAYLOAD, {
        waybill: 'GHN-OTHER',
        carrier: '',
      }),
      null
    );
    assert.equal(
      decodeWaybillTrackingResponse(TRACKING_PAYLOAD, {
        waybill: 'GHN-2026-001',
        carrier: 'GHTK',
      }),
      null
    );
    assert.equal(
      decodeWaybillTrackingResponse(
        {
          ...TRACKING_PAYLOAD,
          data: { ...TRACKING_PAYLOAD.data, events_truncated: false },
        },
        { waybill: 'GHN-2026-001', carrier: '' }
      ),
      null
    );
  });
});

describe('decodeTrackingEventPageResponse', () => {
  it('decodes a valid paginated event page and rejects foreign shipment_id or mismatched page_size', () => {
    const valid = decodeTrackingEventPageResponse(
      {
        data: {
          shipment_id: SHIPMENT_ID,
          events: [
            {
              id: EVENT_2,
              raw_status: 'picked',
              normalized_status: 'PICKING',
              occurred_at: '2026-12-05T10:00:00Z',
              received_at: '2026-12-05T10:02:00Z',
              source: 'POLLING',
            },
          ],
          next_cursor: null,
        },
        meta: {
          correlation_id: 'corr-page-1',
          page_size: 50,
        },
      },
      SHIPMENT_ID,
      50
    );
    assert.ok(valid !== null);
    assert.equal(valid.page.events.length, 1);
    assert.equal(valid.page.next_cursor, null);

    assert.equal(
      decodeTrackingEventPageResponse(
        {
          data: {
            shipment_id: ORDER_ID,
            events: [],
            next_cursor: null,
          },
          meta: { correlation_id: 'corr-page-2', page_size: 50 },
        },
        SHIPMENT_ID,
        50
      ),
      null
    );

    const err = new WaybillTrackingError('not-found', 'corr-404');
    assert.equal(err.kind, 'not-found');
    assert.equal(err.correlationId, 'corr-404');
  });
});
