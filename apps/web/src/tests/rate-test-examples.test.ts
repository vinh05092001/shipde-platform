import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createRateTestExample,
  decodeExampleListEnvelope,
  validateRateTestExampleDraft,
} from '../features/rate-test-examples/rate-test-examples-api';

const VERSION_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_VERSION_ID = '99999999-9999-4999-8999-999999999999';
const EXAMPLE_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';

function sampleListResponse(versionId = VERSION_ID) {
  return {
    data: {
      items: [
        {
          example: {
            id: EXAMPLE_ID,
            version_id: versionId,
            name: 'GX-03 Nội tỉnh 3.2kg',
            zone: 'INTRA_PROVINCE',
            actual_weight_g: 3200,
            dimensions_cm: null,
            expected_total_vnd: 31860,
            created_by: USER_ID,
            created_at: '2026-12-06T02:00:00.000Z',
          },
          calculation: {
            outcome: 'CALCULATED',
            incomplete_reason: null,
            volumetric_g: null,
            chargeable_g: 3200,
            rounded_g: 3500,
            bracket: { up_to_g: 2000, fee_vnd: 22000 },
            extra_steps: { step_g: 500, fee_vnd: 2500, count: 3 },
            fee_vnd: 29500,
            pre_tax_vnd: 29500,
            vat_vnd: 2360,
            total_vnd: 31860,
          },
          passed: true,
        },
      ],
      summary: { total: 1, passed: 1, failed: 0 },
    },
    meta: { correlation_id: 'corr-ex-list' },
  };
}

describe('FEAT-RATE-05 Slice B2 rate-test-examples-api', () => {
  it('validates NFC name, strict integer weight/expected total, DATA_INCOMPLETE null expectation, and partial box rejection', () => {
    const okTotal = validateRateTestExampleDraft({
      name: 'GX-03',
      zone: 'INTRA_PROVINCE',
      actual_weight_g: '3200',
      length_cm: '',
      width_cm: '',
      height_cm: '',
      expectIncomplete: false,
      expected_total_vnd: '31860',
    });
    assert.equal(okTotal.ok, true);
    if (okTotal.ok) {
      assert.equal(okTotal.payload.dimensions_cm, null);
      assert.equal(okTotal.payload.expected_total_vnd, 31860);
    }

    const okIncomplete = validateRateTestExampleDraft({
      name: 'GX-04',
      zone: 'INTER_REGION',
      actual_weight_g: '1400',
      length_cm: '20',
      width_cm: '15',
      height_cm: '10',
      expectIncomplete: true,
      expected_total_vnd: '',
    });
    assert.equal(okIncomplete.ok, true);
    if (okIncomplete.ok) {
      assert.equal(okIncomplete.payload.expected_total_vnd, null);
      assert.deepEqual(okIncomplete.payload.dimensions_cm, { length: 20, width: 15, height: 10 });
    }

    const badPartialBox = validateRateTestExampleDraft({
      name: 'Bad',
      zone: 'INTRA_PROVINCE',
      actual_weight_g: '500',
      length_cm: '10',
      width_cm: '10',
      height_cm: '',
      expectIncomplete: false,
      expected_total_vnd: '15000',
    });
    assert.equal(badPartialBox.ok, false);
  });

  it('decodes closed example list and rejects mismatched version_id or inconsistent summary', () => {
    const decoded = decodeExampleListEnvelope(sampleListResponse(VERSION_ID), VERSION_ID);
    assert.ok(decoded);
    assert.equal(decoded.data.summary.passed, 1);

    const wrongVersion = decodeExampleListEnvelope(
      sampleListResponse(OTHER_VERSION_ID),
      VERSION_ID
    );
    assert.equal(wrongVersion, null);

    const badSummary = sampleListResponse(VERSION_ID);
    badSummary.data.summary.failed = 1;
    assert.equal(decodeExampleListEnvelope(badSummary, VERSION_ID), null);
  });

  it('classifies 409 INVALID_STATE_TRANSITION, DUPLICATE_EXAMPLE_NAME, and EXAMPLE_LIMIT_REACHED without raw server text', async () => {
    const origFetch = globalThis.fetch;
    try {
      for (const code of [
        'INVALID_STATE_TRANSITION',
        'DUPLICATE_EXAMPLE_NAME',
        'EXAMPLE_LIMIT_REACHED',
      ] as const) {
        globalThis.fetch = (async () =>
          new Response(
            JSON.stringify({
              error: { code, message: 'raw-text', retryable: false },
              meta: { correlation_id: `corr-${code}` },
            }),
            { status: 409, headers: { 'content-type': 'application/json' } }
          )) as typeof fetch;

        const res = await createRateTestExample('tok', VERSION_ID, {
          name: 'GX-03',
          zone: 'INTRA_PROVINCE',
          actual_weight_g: 3200,
          dimensions_cm: null,
          expected_total_vnd: 31860,
        });
        assert.deepEqual(res, { kind: 'conflict', code, correlationId: `corr-${code}` });
      }
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
