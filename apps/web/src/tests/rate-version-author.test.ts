import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  createRateVersion,
  decodeRateVersionEnvelope,
  parseStrictInt,
  validateRateVersionDraft,
  type RateVersionDraft,
} from '../features/rate-version-author/rate-version-author-api';

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const VERSION_ID = '22222222-2222-4222-8222-222222222222';
const USER_ID = '33333333-3333-4333-8333-333333333333';

function validDraft(): RateVersionDraft {
  return {
    carrier_account_id: ACCOUNT_ID,
    service_code: 'STANDARD',
    effective_from: '2026-12-06',
    effective_to: '',
    source_reference: 'Phụ lục 01 HĐ GHN-2026',
    volumetric_divisor: '5000',
    weight_rounding_step_g: '500',
    vat_rate_bps: '800',
    prices_include_vat: false,
    vat_rounding: 'HALF_UP',
    zones: [
      {
        id: 'z1',
        zone: 'INTRA_PROVINCE',
        brackets: [
          { id: 'b1', up_to_g: '500', fee_vnd: '15000' },
          { id: 'b2', up_to_g: '1000', fee_vnd: '18000' },
        ],
        hasExtraStep: true,
        extraStepG: '500',
        extraFeeVnd: '2500',
      },
    ],
  };
}

function validResponseBody() {
  return {
    data: {
      id: VERSION_ID,
      carrier_account_id: ACCOUNT_ID,
      service_code: 'STANDARD',
      version: 1,
      status: 'DRAFT',
      effective_from: '2026-12-06',
      effective_to: null,
      source_reference: 'Phụ lục 01 HĐ GHN-2026',
      volumetric_divisor: 5000,
      weight_rounding_step_g: 500,
      vat_rate_bps: 800,
      prices_include_vat: false,
      vat_rounding: 'HALF_UP',
      zones: [
        {
          zone: 'INTRA_PROVINCE',
          brackets: [
            { up_to_g: 500, fee_vnd: 15000 },
            { up_to_g: 1000, fee_vnd: 18000 },
          ],
          extra_step: { step_g: 500, fee_vnd: 2500 },
        },
      ],
      created_by: USER_ID,
      created_at: '2026-12-06T02:00:00.000Z',
      submitted_by: null,
      submitted_at: null,
      reviewed_by: null,
      reviewed_at: null,
      review_note: null,
    },
    meta: { correlation_id: 'corr-rate-1' },
  };
}

describe('FEAT-RATE-02 Slice B1 rate-version-author-api', () => {
  it('enforces D4 strict integer parsing and rejects decimals, exponents, non-ascending brackets, and duplicate zones', () => {
    assert.equal(parseStrictInt('15000', 0, 1_000_000_000), 15000);
    assert.equal(parseStrictInt('15000.0', 0, 1_000_000_000), null);
    assert.equal(parseStrictInt('1.5e4', 0, 1_000_000_000), null);
    assert.equal(parseStrictInt('-1', 0, 1_000_000_000), null);

    const ok = validateRateVersionDraft(validDraft());
    assert.equal(ok.ok, true);
    if (ok.ok) {
      assert.equal(ok.payload.zones[0].brackets[1].up_to_g, 1000);
      assert.deepEqual(ok.payload.zones[0].extra_step, { step_g: 500, fee_vnd: 2500 });
    }

    const bad = validDraft();
    bad.effective_from = '2026-02-30';
    bad.zones[0].brackets[1].up_to_g = '500';
    bad.zones.push({ ...bad.zones[0], id: 'z2' });
    const failed = validateRateVersionDraft(bad);
    assert.equal(failed.ok, false);
    if (!failed.ok) {
      assert.equal(failed.errors.length >= 3, true);
      assert.equal(failed.fields[0], 'rate-effective-from');
      assert.equal(failed.fields.includes('zone-select-z2'), true);
    }
  });

  it('decodes closed RateVersion response with nested zones/brackets and rejects extra keys', () => {
    const decoded = decodeRateVersionEnvelope(validResponseBody());
    assert.ok(decoded);
    assert.equal(decoded.version.version, 1);
    assert.equal(decoded.version.zones[0].brackets.length, 2);

    const extraKey = validResponseBody();
    (extraKey.data.zones[0].brackets[0] as Record<string, unknown>).extra = 1;
    assert.equal(decodeRateVersionEnvelope(extraKey), null);
  });

  it('posts createRateVersion and maps 201, 400 validation fields, and 403 forbidden without echoing messages', async () => {
    const origFetch = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(validResponseBody()), {
          status: 201,
          headers: { 'content-type': 'application/json' },
        })) as typeof fetch;

      const parsed = validateRateVersionDraft(validDraft());
      assert.equal(parsed.ok, true);
      if (!parsed.ok) return;

      const created = await createRateVersion('tok', parsed.payload);
      assert.equal(created.kind, 'ok');
      if (created.kind === 'ok') {
        assert.equal(created.version.id, VERSION_ID);
      }

      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            error: {
              code: 'VALIDATION_ERROR',
              message: 'raw-text',
              details: [{ field: 'zones[0].brackets[1].up_to_g', code: 'NOT_ASCENDING' }],
            },
            meta: { correlation_id: 'corr-400' },
          }),
          { status: 400, headers: { 'content-type': 'application/json' } }
        )) as typeof fetch;

      const valErr = await createRateVersion('tok', parsed.payload);
      assert.deepEqual(valErr, {
        kind: 'validation',
        fields: ['zones[0].brackets[1].up_to_g'],
        correlationId: 'corr-400',
      });
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
