import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildEffectiveRateQuery,
  decodeRateEffectiveVersion,
} from '../features/effective-rate/effective-rate-api';

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const VERSION_ID = '22222222-2222-4222-8222-222222222222';

describe('effective-rate-api', () => {
  it('validates date and RFC 3339 instant bases strictly and rejects impossible dates', () => {
    const byDate = buildEffectiveRateQuery({
      carrierAccountId: ACCOUNT_ID,
      serviceCode: 'standard',
      basis: 'date',
      value: '2026-12-06',
    });
    assert.deepEqual(byDate, {
      query: {
        carrierAccountId: ACCOUNT_ID,
        serviceCode: 'STANDARD',
        basis: 'date',
        value: '2026-12-06',
      },
    });

    const byInstant = buildEffectiveRateQuery({
      carrierAccountId: ACCOUNT_ID,
      serviceCode: 'EXPRESS',
      basis: 'at',
      value: '2026-12-05T17:00:00Z',
    });
    assert.equal('query' in byInstant, true);

    assert.equal(
      'error' in
        buildEffectiveRateQuery({
          carrierAccountId: ACCOUNT_ID,
          serviceCode: 'STANDARD',
          basis: 'date',
          value: '2026-02-30',
        }),
      true
    );
    assert.equal(
      'error' in
        buildEffectiveRateQuery({
          carrierAccountId: ACCOUNT_ID,
          serviceCode: 'STANDARD',
          basis: 'at',
          value: '2026-12-05',
        }),
      true
    );
  });

  it('decodes COVERED and UNCOVERED responses and rejects mismatched version nullability', () => {
    const covered = decodeRateEffectiveVersion({
      carrier_account_id: ACCOUNT_ID,
      service_code: 'STANDARD',
      date: '2026-12-06',
      basis: 'INSTANT_VN',
      coverage: 'COVERED',
      version: {
        id: VERSION_ID,
        version: 2,
        effective_from: '2026-07-01',
        effective_to: null,
      },
    });
    assert.equal(covered.coverage, 'COVERED');
    assert.equal(covered.version?.version, 2);

    const uncovered = decodeRateEffectiveVersion({
      carrier_account_id: ACCOUNT_ID,
      service_code: 'STANDARD',
      date: '2026-01-01',
      basis: 'DATE',
      coverage: 'UNCOVERED',
      version: null,
    });
    assert.equal(uncovered.version, null);

    assert.throws(() =>
      decodeRateEffectiveVersion({
        carrier_account_id: ACCOUNT_ID,
        service_code: 'STANDARD',
        date: '2026-12-06',
        basis: 'DATE',
        coverage: 'COVERED',
        version: null,
      })
    );
    assert.throws(() =>
      decodeRateEffectiveVersion({
        carrier_account_id: ACCOUNT_ID,
        service_code: 'STANDARD',
        date: '2026-12-06',
        basis: 'DATE',
        coverage: 'UNCOVERED',
        version: {
          id: VERSION_ID,
          version: 1,
          effective_from: '2026-01-01',
          effective_to: null,
        },
      })
    );
  });
});
