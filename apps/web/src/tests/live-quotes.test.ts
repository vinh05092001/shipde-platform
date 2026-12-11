import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  buildLiveQuotePayload,
  decodeLiveQuoteData,
  LiveQuoteError,
  requestLiveQuotes,
} from '../features/live-quotes/live-quotes-api';
import {
  availabilityGuidance,
  effectiveQuoteState,
  formatPickupWindow,
  formatRemainingExpiry,
  formatSlaDays,
} from '../features/live-quotes/normalized-quote';

const ACCT_1 = '11111111-1111-4111-8111-111111111111';
const ACCT_2 = '22222222-2222-4222-8222-222222222222';
const RECEIVED_AT = '2026-12-06T03:00:00.000Z';
const EXPIRES_PROVIDER = '2026-12-06T04:00:00.000Z';
const EXPIRES_POLICY_15M = '2026-12-06T03:15:00.000Z';
const EXPIRES_POLICY_24H = '2026-12-07T03:00:00.000Z';
const EXPIRES_PAST = '2026-12-06T02:55:00.000Z';

function separateOption() {
  return {
    service_code: 'STANDARD',
    total_fee_vnd: 35500,
    expires_at: EXPIRES_PROVIDER,
    sla_days: { min_days: 2, max_days: 3 },
    normalized: {
      service_code: 'STANDARD',
      fee_catalog_revision: 'CATALOG-2026-10-31',
      components: [
        { code: 'BASE_FREIGHT', category: 'BASE', amount_vnd: 25000, vat_applicable: true },
        {
          code: 'REMOTE_AREA_SURCHARGE',
          category: 'SURCHARGE',
          amount_vnd: 3000,
          vat_applicable: true,
        },
        { code: 'COD_FEE', category: 'COD', amount_vnd: 3000, vat_applicable: true },
        { code: 'INSURANCE_FEE', category: 'INSURANCE', amount_vnd: 2000, vat_applicable: true },
        { code: 'VAT', category: 'VAT', amount_vnd: 2500, vat_applicable: false },
      ],
      subtotal_excl_vat_vnd: 33000,
      vat: { state: 'SEPARATE', amount_vnd: 2500 },
      total_payable_vnd: 35500,
      sla: {
        estimated_delivery_at: '2026-12-08T10:00:00.000Z',
        min_days: 2,
        max_days: 3,
      },
      pickup_window: {
        start_at: '2026-12-06T07:00:00.000Z',
        end_at: '2026-12-06T10:00:00.000Z',
      },
      received_at: RECEIVED_AT,
      expires_at: EXPIRES_PROVIDER,
      expiry_source: 'PROVIDER',
      state: 'AVAILABLE',
    },
  };
}

function wrapSingleOption(option: unknown) {
  return {
    results: [
      {
        carrier_account_id: ACCT_1,
        carrier_code: 'GHN',
        availability: 'AVAILABLE',
        reason_code: null,
        latency_ms: 145,
        options: [option],
      },
    ],
    truncated: false,
  };
}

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
    assert.deepEqual(Object.keys(data.results[0].options[0]), [
      'service_code',
      'total_fee_vnd',
      'expires_at',
      'sla_days',
    ]);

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

  it('AC-QTE-02-12: decodes normalized options for SEPARATE, INCLUDED, EXCLUDED, UNKNOWN VAT while preserving exact legacy options', () => {
    const includedOption = {
      service_code: 'EXPRESS',
      total_fee_vnd: 42000,
      expires_at: EXPIRES_POLICY_24H,
      sla_days: { min_days: 1, max_days: 1 },
      normalized: {
        service_code: 'EXPRESS',
        fee_catalog_revision: 'CATALOG-2026-10-31',
        components: [
          { code: 'BASE_FREIGHT', category: 'BASE', amount_vnd: 40000, vat_applicable: true },
          { code: 'SURCHARGE', category: 'SURCHARGE', amount_vnd: 2000, vat_applicable: true },
        ],
        subtotal_excl_vat_vnd: null,
        vat: { state: 'INCLUDED', amount_vnd: null },
        total_payable_vnd: 42000,
        sla: { estimated_delivery_at: null, min_days: 1, max_days: 1 },
        pickup_window: null,
        received_at: RECEIVED_AT,
        expires_at: EXPIRES_POLICY_24H,
        expiry_source: 'PLATFORM_POLICY',
        state: 'AVAILABLE',
      },
    };

    const excludedExpiredOption = {
      service_code: 'ECO',
      total_fee_vnd: 21000,
      expires_at: EXPIRES_PAST,
      sla_days: { min_days: 3, max_days: 5 },
      normalized: {
        service_code: 'ECO',
        fee_catalog_revision: 'CATALOG-2026-10-31',
        components: [
          { code: 'BASE_FREIGHT', category: 'BASE', amount_vnd: 21000, vat_applicable: true },
        ],
        subtotal_excl_vat_vnd: 21000,
        vat: { state: 'EXCLUDED', amount_vnd: null },
        total_payable_vnd: 21000,
        sla: { estimated_delivery_at: null, min_days: 3, max_days: 5 },
        pickup_window: null,
        received_at: RECEIVED_AT,
        expires_at: EXPIRES_PAST,
        expiry_source: 'PROVIDER',
        state: 'EXPIRED',
      },
    };

    const unknownVatOption = {
      service_code: 'SAVER',
      total_fee_vnd: 19500,
      expires_at: EXPIRES_POLICY_15M,
      sla_days: null,
      normalized: {
        service_code: 'SAVER',
        fee_catalog_revision: 'CATALOG-2026-10-31',
        components: [
          { code: 'BASE_FREIGHT', category: 'BASE', amount_vnd: 18000, vat_applicable: true },
          { code: 'OTHER_FEE', category: 'SURCHARGE', amount_vnd: 1500, vat_applicable: true },
        ],
        subtotal_excl_vat_vnd: null,
        vat: { state: 'UNKNOWN', amount_vnd: null },
        total_payable_vnd: 19500,
        sla: { estimated_delivery_at: null, min_days: null, max_days: null },
        pickup_window: null,
        received_at: RECEIVED_AT,
        expires_at: EXPIRES_POLICY_15M,
        expiry_source: 'PLATFORM_POLICY',
        state: 'AVAILABLE',
      },
    };

    const legacyOption = {
      service_code: 'LEGACY_STD',
      total_fee_vnd: 28000,
      expires_at: null,
      sla_days: null,
    };

    const decoded = decodeLiveQuoteData({
      results: [
        {
          carrier_account_id: ACCT_1,
          carrier_code: 'GHN',
          availability: 'AVAILABLE',
          reason_code: null,
          latency_ms: 180,
          options: [
            separateOption(),
            includedOption,
            excludedExpiredOption,
            unknownVatOption,
            legacyOption,
          ],
        },
      ],
      truncated: false,
    });

    const opts = decoded.results[0].options;
    assert.equal(opts.length, 5);
    assert.equal(opts[0].normalized?.vat.state, 'SEPARATE');
    assert.equal(opts[0].normalized?.vat.amount_vnd, 2500);
    assert.equal(opts[0].normalized?.subtotal_excl_vat_vnd, 33000);
    assert.equal(opts[0].normalized?.components.length, 5);
    assert.equal(opts[1].normalized?.vat.state, 'INCLUDED');
    assert.equal(opts[1].normalized?.subtotal_excl_vat_vnd, null);
    assert.equal(opts[2].normalized?.vat.state, 'EXCLUDED');
    assert.equal(opts[2].normalized?.state, 'EXPIRED');
    assert.equal(opts[3].normalized?.vat.state, 'UNKNOWN');
    assert.equal(opts[3].normalized?.expiry_source, 'PLATFORM_POLICY');
    assert.equal(Object.hasOwn(opts[4], 'normalized'), false);
    assert.deepEqual(Object.keys(opts[4]), [
      'service_code',
      'total_fee_vnd',
      'expires_at',
      'sla_days',
    ]);
  });

  it('AC-QTE-02-13: rejects malformed, contradictory normalized payloads and raw provider attributes', () => {
    const base = separateOption();

    const invalidCases: Array<[string, unknown]> = [
      ['normalized is null', { ...base, normalized: null }],
      ['normalized is explicit undefined', { ...base, normalized: undefined }],
      ['raw provider attribute on option', { ...base, raw_provider_payload: { x: 1 } }],
      [
        'raw provider attribute on normalized',
        { ...base, normalized: { ...base.normalized, vat_rate: 0.1 } },
      ],
      [
        'raw provider attribute on component',
        {
          ...base,
          normalized: {
            ...base.normalized,
            components: base.normalized.components.map((c, i) =>
              i === 0 ? { ...c, provider_code: 'ghn_main' } : c
            ),
          },
        },
      ],
      [
        'missing BASE_FREIGHT',
        {
          ...base,
          total_fee_vnd: 3000,
          normalized: {
            ...base.normalized,
            components: [
              { code: 'COD_FEE', category: 'COD', amount_vnd: 3000, vat_applicable: true },
            ],
            subtotal_excl_vat_vnd: null,
            vat: { state: 'UNKNOWN', amount_vnd: null },
            total_payable_vnd: 3000,
          },
        },
      ],
      [
        'duplicate component code',
        {
          ...base,
          total_fee_vnd: 50000,
          normalized: {
            ...base.normalized,
            components: [
              { code: 'BASE_FREIGHT', category: 'BASE', amount_vnd: 25000, vat_applicable: true },
              { code: 'BASE_FREIGHT', category: 'BASE', amount_vnd: 25000, vat_applicable: true },
            ],
            subtotal_excl_vat_vnd: null,
            vat: { state: 'UNKNOWN', amount_vnd: null },
            total_payable_vnd: 50000,
          },
        },
      ],
      [
        'components out of catalog order',
        {
          ...base,
          normalized: {
            ...base.normalized,
            components: [...base.normalized.components].reverse(),
          },
        },
      ],
      [
        'component category mismatch',
        {
          ...base,
          normalized: {
            ...base.normalized,
            components: base.normalized.components.map((c) =>
              c.code === 'BASE_FREIGHT' ? { ...c, category: 'SURCHARGE' } : c
            ),
          },
        },
      ],
      [
        'VAT component with vat_applicable true',
        {
          ...base,
          normalized: {
            ...base.normalized,
            components: base.normalized.components.map((c) =>
              c.code === 'VAT' ? { ...c, vat_applicable: true } : c
            ),
          },
        },
      ],
      [
        'component sum does not equal total_payable_vnd',
        {
          ...base,
          total_fee_vnd: 36000,
          normalized: { ...base.normalized, total_payable_vnd: 36000 },
        },
      ],
      [
        'fractional VND amount',
        {
          ...base,
          normalized: {
            ...base.normalized,
            components: base.normalized.components.map((c) =>
              c.code === 'BASE_FREIGHT' ? { ...c, amount_vnd: 25000.5 } : c
            ),
          },
        },
      ],
      [
        'parent total_fee_vnd disagrees with normalized.total_payable_vnd',
        { ...base, total_fee_vnd: 35000 },
      ],
      [
        'parent service_code disagrees with normalized.service_code',
        { ...base, service_code: 'OTHER' },
      ],
      ['parent expires_at disagrees with normalized.expires_at', { ...base, expires_at: null }],
      [
        'parent sla_days disagrees with normalized.sla',
        { ...base, sla_days: { min_days: 1, max_days: 2 } },
      ],
      [
        'half-null normalized.sla',
        {
          ...base,
          sla_days: null,
          normalized: {
            ...base.normalized,
            sla: { estimated_delivery_at: null, min_days: 2, max_days: null },
          },
        },
      ],
      [
        'UNKNOWN VAT with non-null amount_vnd',
        {
          ...base,
          total_fee_vnd: 25000,
          normalized: {
            ...base.normalized,
            components: [
              { code: 'BASE_FREIGHT', category: 'BASE', amount_vnd: 25000, vat_applicable: true },
            ],
            subtotal_excl_vat_vnd: null,
            vat: { state: 'UNKNOWN', amount_vnd: 0 },
            total_payable_vnd: 25000,
          },
        },
      ],
      [
        'INCLUDED VAT with non-null subtotal_excl_vat_vnd',
        {
          ...base,
          total_fee_vnd: 25000,
          normalized: {
            ...base.normalized,
            components: [
              { code: 'BASE_FREIGHT', category: 'BASE', amount_vnd: 25000, vat_applicable: true },
            ],
            subtotal_excl_vat_vnd: 22727,
            vat: { state: 'INCLUDED', amount_vnd: null },
            total_payable_vnd: 25000,
          },
        },
      ],
      [
        'EXCLUDED VAT with wrong subtotal_excl_vat_vnd',
        {
          ...base,
          total_fee_vnd: 25000,
          normalized: {
            ...base.normalized,
            components: [
              { code: 'BASE_FREIGHT', category: 'BASE', amount_vnd: 25000, vat_applicable: true },
            ],
            subtotal_excl_vat_vnd: 24000,
            vat: { state: 'EXCLUDED', amount_vnd: null },
            total_payable_vnd: 25000,
          },
        },
      ],
      [
        'SEPARATE VAT mismatch with VAT line',
        {
          ...base,
          normalized: {
            ...base.normalized,
            vat: { state: 'SEPARATE', amount_vnd: 2000 },
          },
        },
      ],
      [
        'inverted pickup_window',
        {
          ...base,
          normalized: {
            ...base.normalized,
            pickup_window: {
              start_at: '2026-12-06T10:00:00.000Z',
              end_at: '2026-12-06T07:00:00.000Z',
            },
          },
        },
      ],
      [
        'invalid calendar date Feb 30',
        {
          ...base,
          normalized: {
            ...base.normalized,
            sla: { ...base.normalized.sla, estimated_delivery_at: '2026-02-30T10:00:00.000Z' },
          },
        },
      ],
      [
        'state AVAILABLE when expires_at <= received_at',
        {
          ...base,
          expires_at: EXPIRES_PAST,
          normalized: {
            ...base.normalized,
            expires_at: EXPIRES_PAST,
            state: 'AVAILABLE',
          },
        },
      ],
      [
        'state EXPIRED when expires_at > received_at',
        {
          ...base,
          normalized: {
            ...base.normalized,
            state: 'EXPIRED',
          },
        },
      ],
      [
        'expiry beyond 24h ceiling',
        {
          ...base,
          expires_at: '2026-12-08T03:00:00.000Z',
          normalized: {
            ...base.normalized,
            expires_at: '2026-12-08T03:00:00.000Z',
          },
        },
      ],
      [
        'PLATFORM_POLICY with arbitrary non-policy TTL',
        {
          ...base,
          expires_at: EXPIRES_PROVIDER,
          normalized: {
            ...base.normalized,
            expires_at: EXPIRES_PROVIDER,
            expiry_source: 'PLATFORM_POLICY',
          },
        },
      ],
    ];

    for (const [label, option] of invalidCases) {
      assert.throws(() => decodeLiveQuoteData(wrapSingleOption(option)), `should reject: ${label}`);
    }

    // Untrusted object shapes: accessor getter, non-plain prototype, sparse components array
    const withGetter = separateOption();
    let getterRead = false;
    Object.defineProperty(withGetter.normalized, 'service_code', {
      enumerable: true,
      get() {
        getterRead = true;
        return 'STANDARD';
      },
    });
    assert.throws(() => decodeLiveQuoteData(wrapSingleOption(withGetter)));
    assert.equal(getterRead, false, 'decoder must reject getters without invoking them');

    const customProto = Object.assign(Object.create({ inherited: true }), base.normalized);
    assert.throws(() =>
      decodeLiveQuoteData(wrapSingleOption({ ...base, normalized: customProto }))
    );

    const sparseComponents = new Array(2);
    sparseComponents[0] = base.normalized.components[0];
    assert.throws(() =>
      decodeLiveQuoteData(
        wrapSingleOption({
          ...base,
          normalized: { ...base.normalized, components: sparseComponents },
        })
      )
    );
  });

  it('AC-QTE-02-15: computes live expiry state and truthful Vietnamese formatting helpers', () => {
    const expiresMs = Date.parse(EXPIRES_PROVIDER);
    assert.equal(
      effectiveQuoteState({ state: 'AVAILABLE', expires_at: EXPIRES_PROVIDER }, expiresMs - 1),
      'AVAILABLE'
    );
    assert.equal(
      effectiveQuoteState({ state: 'AVAILABLE', expires_at: EXPIRES_PROVIDER }, expiresMs),
      'EXPIRED'
    );
    assert.equal(
      effectiveQuoteState({ state: 'EXPIRED', expires_at: EXPIRES_PROVIDER }, expiresMs - 60_000),
      'EXPIRED'
    );
    assert.equal(
      effectiveQuoteState({ state: 'AVAILABLE', expires_at: EXPIRES_PROVIDER }, Number.NaN),
      'EXPIRED'
    );

    assert.equal(formatRemainingExpiry(EXPIRES_PROVIDER, expiresMs - 30_000), 'Còn 30 giây');
    assert.equal(formatRemainingExpiry(EXPIRES_PROVIDER, expiresMs - 14 * 60_000), 'Còn 14 phút');
    assert.equal(
      formatRemainingExpiry(EXPIRES_PROVIDER, expiresMs - 90 * 60_000),
      'Còn 1 giờ 30 phút'
    );
    assert.equal(formatRemainingExpiry(EXPIRES_PROVIDER, expiresMs), 'Đã hết hạn');

    assert.equal(formatSlaDays(null, null), 'Hãng không cam kết');
    assert.equal(formatSlaDays(1, 1), '1 ngày');
    assert.equal(formatSlaDays(2, 3), '2–3 ngày');

    assert.equal(formatPickupWindow(null), 'Hãng không nêu khung lấy hàng');
    assert.match(
      formatPickupWindow({
        start_at: '2026-12-06T07:00:00.000Z',
        end_at: '2026-12-06T10:00:00.000Z',
      }),
      /14:00\s*–\s*17:00/
    );

    assert.match(
      availabilityGuidance('UNKNOWN_ERROR', 'TIMEOUT') ?? '',
      /không có nghĩa là tuyến bị từ chối/
    );
    assert.match(
      availabilityGuidance('UNKNOWN_ERROR', 'ADAPTER_UNAVAILABLE') ?? '',
      /không phải từ chối tuyến/
    );
    assert.match(
      availabilityGuidance('UNSUPPORTED', 'NO_MATCHING_SERVICE') ?? '',
      /bộ lọc mã dịch vụ/
    );
    assert.match(
      availabilityGuidance('ACCOUNT_ACTION_REQUIRED', 'TOKEN_EXPIRED') ?? '',
      /xác thực lại/
    );
  });

  it('AC-QTE-02-14: requestLiveQuotes enforces session token match before fetch and maps 401/403/invalid without leaking server message', async () => {
    const origWindow = (globalThis as { window?: unknown }).window;
    const origLocalStorage = (globalThis as { localStorage?: unknown }).localStorage;
    const origFetch = globalThis.fetch;
    const store = new Map<string, string>();
    const fakeStorage = { getItem: (k: string) => store.get(k) ?? null };
    (globalThis as { window?: unknown }).window = { localStorage: fakeStorage };
    (globalThis as { localStorage?: unknown }).localStorage = fakeStorage;
    const payload = {
      origin: { province_code: '79', district_code: '760', ward_code: '26734' },
      destination: { province_code: '01', district_code: '001', ward_code: '00001' },
      parcel: { weight_gram: 1000, declared_value_vnd: 300000 },
      cod_amount_vnd: 300000,
    };

    try {
      let fetchCalls = 0;
      globalThis.fetch = (async () => {
        fetchCalls += 1;
        return new Response(
          JSON.stringify({
            error: { code: 'FORBIDDEN', message: 'INTERNAL_SECRET_LEAK' },
            meta: { correlation_id: 'corr-403-body' },
          }),
          { status: 403, headers: { 'Content-Type': 'application/json' } }
        );
      }) as typeof fetch;

      // Stale tab: localStorage switched to another tab's token -> rejects before fetch
      store.set('shipde_session_ref', 'newer-tab-token');
      await assert.rejects(
        () => requestLiveQuotes(payload, undefined, 'old-tab-token'),
        (err: unknown) => err instanceof LiveQuoteError && err.kind === 'stale-session'
      );
      assert.equal(fetchCalls, 0);

      // Matching token + 403 -> forbidden without echoing server message
      store.set('shipde_session_ref', 'active-token');
      await assert.rejects(
        () => requestLiveQuotes(payload, undefined, 'active-token'),
        (err: unknown) =>
          err instanceof LiveQuoteError &&
          err.kind === 'forbidden' &&
          err.correlationId === 'corr-403-body' &&
          !err.message.includes('INTERNAL_SECRET_LEAK')
      );
      assert.equal(fetchCalls, 1);

      // 200 with contradictory normalized option -> invalid with response correlation_id
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            data: wrapSingleOption({ ...separateOption(), total_fee_vnd: 1 }),
            meta: { correlation_id: 'corr-bad-norm' },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )) as typeof fetch;
      await assert.rejects(
        () => requestLiveQuotes(payload, undefined, 'active-token'),
        (err: unknown) =>
          err instanceof LiveQuoteError &&
          err.kind === 'invalid' &&
          err.correlationId === 'corr-bad-norm'
      );

      const validEnvelope = {
        data: wrapSingleOption(separateOption()),
        meta: { correlation_id: 'corr-other-account' },
      };
      globalThis.fetch = (async () => Response.json(validEnvelope)) as typeof fetch;
      await assert.rejects(
        () => requestLiveQuotes({ ...payload, account_ids: [ACCT_2] }, undefined, 'active-token'),
        (err: unknown) =>
          err instanceof LiveQuoteError &&
          err.kind === 'invalid' &&
          err.correlationId === 'corr-other-account'
      );
      const requested = await requestLiveQuotes(
        { ...payload, account_ids: [ACCT_1] },
        undefined,
        'active-token'
      );
      assert.equal(requested.data.results[0]?.carrier_account_id, ACCT_1);

      const controller = new AbortController();
      globalThis.fetch = (async () =>
        Object.assign(Response.json(validEnvelope), {
          json: async () => {
            controller.abort();
            return validEnvelope;
          },
        })) as typeof fetch;
      await assert.rejects(
        () => requestLiveQuotes(payload, controller.signal, 'active-token'),
        (err: unknown) => err instanceof DOMException && err.name === 'AbortError'
      );
    } finally {
      globalThis.fetch = origFetch;
      if (origWindow === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = origWindow;
      }
      if (origLocalStorage === undefined) {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      } else {
        (globalThis as { localStorage?: unknown }).localStorage = origLocalStorage;
      }
    }
  });
});
