import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildLiveQuotePayload,
  decodeLiveQuoteData,
} from '../features/live-quotes/live-quotes-api';

const ACCT_1 = '11111111-1111-4111-8111-111111111111';
const ACCT_2 = '22222222-2222-4222-8222-222222222222';

describe('live-quotes-api', () => {
  it('validates all-or-none parcel dimensions, integer VND, and GSO codes', () => {
    const ok = buildLiveQuotePayload({
      originProvince: '79',
      originDistrict: '760',
      originWard: '26734',
      destProvince: '01',
      destDistrict: '001',
      destWard: '00001',
      weightGram: '1000',
      lengthCm: '',
      widthCm: '',
      heightCm: '',
      declaredValueVnd: '300000',
      codAmountVnd: '300000',
      serviceCodes: 'STANDARD, EXPRESS',
    });
    assert.equal('payload' in ok, true);

    const partialDims = buildLiveQuotePayload({
      originProvince: '79',
      originDistrict: '760',
      originWard: '26734',
      destProvince: '01',
      destDistrict: '001',
      destWard: '00001',
      weightGram: '1000',
      lengthCm: '20',
      widthCm: '',
      heightCm: '10',
      declaredValueVnd: '300000',
      codAmountVnd: '300000',
    });
    assert.equal('error' in partialDims, true);
  });

  it('decodes mixed AVAILABLE and UNKNOWN_ERROR TIMEOUT results and rejects options on non-AVAILABLE', () => {
    const data = decodeLiveQuoteData({
      results: [
        {
          carrier_account_id: ACCT_1,
          carrier_code: 'GHN',
          availability: 'AVAILABLE',
          reason_code: null,
          latency_ms: 145,
          options: [
            {
              service_code: 'STANDARD',
              total_fee_vnd: 28000,
              expires_at: '2026-12-06T03:00:00.000Z',
              sla_days: { min_days: 2, max_days: 3 },
            },
          ],
        },
        {
          carrier_account_id: ACCT_2,
          carrier_code: 'GHTK',
          availability: 'UNKNOWN_ERROR',
          reason_code: 'TIMEOUT',
          latency_ms: 6000,
          options: [],
        },
      ],
      truncated: false,
    });
    assert.equal(data.results.length, 2);
    assert.equal(data.results[1].availability, 'UNKNOWN_ERROR');

    assert.throws(() =>
      decodeLiveQuoteData({
        results: [
          {
            carrier_account_id: ACCT_2,
            carrier_code: 'GHTK',
            availability: 'UNKNOWN_ERROR',
            reason_code: 'TIMEOUT',
            latency_ms: 6000,
            options: [
              {
                service_code: 'STD',
                total_fee_vnd: 25000,
                expires_at: null,
                sla_days: null,
              },
            ],
          },
        ],
        truncated: false,
      })
    );
  });
});
