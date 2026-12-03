import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import type { RateContractVersion, RateRule } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import {
  DuplicateKeyError,
  bodyRejection,
  isCreateTarget,
  parseRateVersionBody,
  rewriteRateVersionPath,
} from './rate-version-body-parser';
import { rateVersionInput } from './rate-version-input';
import { RateVersionsExceptionFilter } from './rate-versions.filter';
import { toRateVersion } from './rate-versions.service';

/** GOLD-1 from the Work Item: the rule set the golden examples GX-01..GX-08 are computed on. */
const GOLD_1 = {
  carrier_account_id: '6f1c2d3e-4b5a-4c7d-8e9f-0a1b2c3d4e5f',
  service_code: 'STANDARD',
  effective_from: '2027-01-01',
  effective_to: null,
  source_reference: 'Phu luc 2, trang 3, muc 2.1',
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
        { up_to_g: 2000, fee_vnd: 22000 },
      ],
      extra_step: { step_g: 500, fee_vnd: 2500 },
    },
    {
      zone: 'INTER_REGION',
      brackets: [
        { up_to_g: 500, fee_vnd: 30000 },
        { up_to_g: 1000, fee_vnd: 35000 },
      ],
    },
  ],
};

function fieldOf(body: unknown): string | undefined {
  try {
    rateVersionInput(body);
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    assert.equal(err.code, 'VALIDATION_ERROR');
    assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET-MARKER/);
    return err.fields?.[0]?.field;
  }
  return undefined;
}

const zone0 = GOLD_1.zones[0];
const withZone0 = (patch: Record<string, unknown>) => ({
  ...GOLD_1,
  zones: [{ ...zone0, ...patch }, GOLD_1.zones[1]],
});

test('AC-RATE-02-02 rejects each invalid create body by field name without echoing values', () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ ...GOLD_1, merchant_id: 'SECRET-MARKER' }, 'body'],
    [{ ...GOLD_1, carrier_account_id: 'SECRET-MARKER' }, 'carrier_account_id'],
    [{ ...GOLD_1, service_code: 'standard' }, 'service_code'],
    [{ ...GOLD_1, source_reference: '   ' }, 'source_reference'],
    [{ ...GOLD_1, effective_from: '2027-02-30' }, 'effective_from'],
    [{ ...GOLD_1, effective_to: '2026-12-31' }, 'effective_to'],
    [{ ...GOLD_1, volumetric_divisor: undefined }, 'volumetric_divisor'],
    [{ ...GOLD_1, weight_rounding_step_g: 0 }, 'weight_rounding_step_g'],
    [{ ...GOLD_1, vat_rate_bps: 7.5 }, 'vat_rate_bps'],
    [{ ...GOLD_1, vat_rate_bps: Number.NaN }, 'vat_rate_bps'],
    [{ ...GOLD_1, prices_include_vat: 'false' }, 'prices_include_vat'],
    [{ ...GOLD_1, vat_rounding: 'BANKERS' }, 'vat_rounding'],
    [{ ...GOLD_1, zones: [] }, 'zones'],
    [{ ...GOLD_1, zones: [zone0, zone0] }, 'zones'],
    [withZone0({ zone: 'SECRET-MARKER' }), 'zones[0].zone'],
    [withZone0({ brackets: [] }), 'zones[0].brackets'],
    [
      withZone0({ brackets: [zone0.brackets[1], zone0.brackets[0]] }),
      'zones[0].brackets[1].up_to_g',
    ],
    [withZone0({ brackets: [{ up_to_g: 500, fee_vnd: -1 }] }), 'zones[0].brackets[0].fee_vnd'],
    [
      withZone0({ brackets: [{ up_to_g: 500, fee_vnd: 1_000_000_001 }] }),
      'zones[0].brackets[0].fee_vnd',
    ],
    [withZone0({ extra_step: { step_g: 500, fee_vnd: 1, x: 1 } }), 'zones[0].extra_step'],
    [withZone0({ extra_step: { step_g: 0, fee_vnd: 1 } }), 'zones[0].extra_step.step_g'],
  ];
  for (const [body, field] of cases) assert.equal(fieldOf(body), field, field);
  assert.equal(fieldOf([]), 'body');
  assert.equal(fieldOf({ ...GOLD_1, '': 1 }), 'body');
  // An unknown key is reported on its container with UNKNOWN_FIELD; its name is never echoed.
  try {
    rateVersionInput({ ...GOLD_1, private_note: 1 });
    assert.fail('accepted an unknown key');
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.deepEqual(err.fields?.[0], {
      field: 'body',
      code: 'UNKNOWN_FIELD',
      message: 'Kiểm tra trường này',
    });
    assert.doesNotMatch(JSON.stringify(err.getResponse()), /private_note/);
  }

  const parsed = rateVersionInput({ ...GOLD_1, source_reference: '  Muc 2.1 ' });
  assert.equal(parsed.source_reference, 'Muc 2.1');
  assert.equal(parsed.effective_from.toISOString(), '2027-01-01T00:00:00.000Z');
  assert.equal(parsed.zones[1].extra_step, null);
  assert.deepEqual(parsed.zones[0].brackets, zone0.brackets);
});

test('AC-RATE-02-02 the body reader rejects non-integer literals and repeated keys', () => {
  const body = (text: string) => parseRateVersionBody(Buffer.from(text, 'utf8'));
  const golden = JSON.stringify(GOLD_1);
  assert.deepEqual(body(golden), GOLD_1);
  // JSON.parse would round 15000.0000000000001 to 15000 and read 1.5e4 as 15000.
  for (const literal of ['15000.0', '15000.0000000000001', '1.5e4', '15000E0']) {
    const parsed = body(golden.replace('"fee_vnd":15000', `"fee_vnd":${literal}`));
    assert.equal(fieldOf(parsed), 'zones[0].brackets[0].fee_vnd', literal);
  }
  // A repeated key names the field path the validator would use.
  const repeatedAt = (text: string) => {
    try {
      body(text);
    } catch (err) {
      return err instanceof DuplicateKeyError ? err.field : 'not-a-duplicate';
    }
    return 'accepted';
  };
  const top = golden.replace('{"carrier_account_id"', '{"vat_rate_bps":0,"carrier_account_id"');
  assert.equal(repeatedAt(top), 'vat_rate_bps');
  const fee = golden.replace('"fee_vnd":15000', '"fee_vnd":1,"fee_vnd":15000');
  assert.equal(repeatedAt(fee), 'zones[0].brackets[0].fee_vnd');
  const step = golden.replace('"step_g":500', '"step_g":500,"step_g":500');
  assert.equal(repeatedAt(step), 'zones[0].extra_step.step_g');
  const later = golden.replace('"fee_vnd":35000', '"fee_vnd":35000,"fee_vnd":1');
  assert.equal(repeatedAt(later), 'zones[1].brackets[1].fee_vnd');
  assert.equal(repeatedAt('{"x\u00e9":{"a":1,"a":2}}'), 'body');
  assert.equal(repeatedAt('{"a":'), 'not-a-duplicate');
  // A path that is not a contract field is shown as `body`, never by its client-chosen name.
  assert.equal(repeatedAt('{"private_note":1,"private_note":2}'), 'body');
  assert.equal(repeatedAt('{"zone":1,"zone":2}'), 'body');
  assert.equal(repeatedAt('{"zones":[{"brackets":[{"up_to_g":1,"note":1,"note":2}]}]}'), 'body');
  // The path is checked segment by segment (object key vs array index), never as formatted text:
  // a literal key that spells a nested path is an unknown top-level key.
  for (const text of [
    '{"zones[0].zone":1,"zones[0].zone":2}',
    '{"zones[0].brackets[0].fee_vnd":1,"zones[0].brackets[0].fee_vnd":2}',
    '{"zones":[{"brackets[0].fee_vnd":1,"brackets[0].fee_vnd":2}]}',
    '{"zones":[{"extra_step.step_g":1,"extra_step.step_g":2}]}',
    '{"zones\\u005b0].zone":1,"zones[0].zone":2}',
    '{"zones":{"zone":1,"zone":2}}',
    '{"zones":{"0":{"zone":1,"zone":2}}}',
    '{"zones":[[{"zone":1,"zone":2}]]}',
    '{"zones":[{"brackets":{"0":{"fee_vnd":1,"fee_vnd":2}}}]}',
    '{"zones":[{"extra_step":[{"step_g":1,"step_g":2}]}]}',
    '{"zones":[{"zone":{"zone":1,"zone":2}}]}',
    '{"vat_rate_bps":{"zone":1,"zone":2}}',
    '{"zones":[{},{},{},{},{},{"zone":1,"zone":2}]}',
    `{"zones":[{"brackets":[${'{},'.repeat(50)}{"fee_vnd":1,"fee_vnd":2}]}]}`,
  ])
    assert.equal(repeatedAt(text), 'body', text);
  assert.equal(repeatedAt('{"zones":[{"zone":1,"zone":2}]}'), 'zones[0].zone');
  assert.equal(repeatedAt('{"zones":[{},{},{},{},{"zone":1,"zone":2}]}'), 'zones[4].zone');
  const last = `{"zones":[{"brackets":[${'{},'.repeat(49)}{"fee_vnd":1,"fee_vnd":2}]}]}`;
  assert.equal(repeatedAt(last), 'zones[0].brackets[49].fee_vnd');
  // The code follows the detected error, whatever field is shown.
  for (const text of ['{"private_note":1,"private_note":2}', '{"x-y":1,"x-y":2}', fee]) {
    let caught: unknown;
    try {
      body(text);
    } catch (err) {
      caught = err;
    }
    assert.equal(bodyRejection(caught).code, 'DUPLICATE_KEY', text);
  }
  assert.deepEqual(bodyRejection(new SyntaxError('x')), { field: 'body', code: 'INVALID_JSON' });
});

test('AC-RATE-02-01 an absolute-form create target is still read as the create body', () => {
  const post = (originalUrl: string) =>
    isCreateTarget(Object.assign({ method: 'POST', originalUrl }) as never);
  assert.equal(post('http://shipde.test/api/v1/rates/versions'), true);
  assert.equal(post('/API/v1/Rates/Versions/?x=1'), true);
  assert.equal(post('/api/v1/rates/versions/abc'), false);
  assert.equal(
    isCreateTarget(
      Object.assign({ method: 'GET', originalUrl: '/api/v1/rates/versions' }) as never
    ),
    false
  );
});

test('AC-RATE-02-04 an undecodable id segment becomes the canonical unknown id', () => {
  assert.equal(
    rewriteRateVersionPath('/api/v1/rates/versions/%FF'),
    '/api/v1/rates/versions/invalid'
  );
  assert.equal(
    rewriteRateVersionPath('/API/v1/Rates/Versions/%E0%A4?x=1'),
    '/API/v1/Rates/Versions/invalid?x=1'
  );
  const ok = '/api/v1/rates/versions/6f1c2d3e-4b5a-4c7d-8e9f-0a1b2c3d4e5f';
  assert.equal(rewriteRateVersionPath(ok), ok);
  assert.equal(rewriteRateVersionPath('/api/v1/orders/%FF'), '/api/v1/orders/%FF');
});

function storedRow(rules: Partial<RateRule>[]): RateContractVersion & { rules: RateRule[] } {
  const parsed = rateVersionInput(GOLD_1);
  const { zones: _zones, ...header } = parsed;
  return {
    ...header,
    id: '0e7d0c1a-2b3c-4d5e-8f60-718293a4b5c6',
    merchant_id: '1e7d0c1a-2b3c-4d5e-8f60-718293a4b5c6',
    version: 1,
    status: 'DRAFT',
    created_by: '2e7d0c1a-2b3c-4d5e-8f60-718293a4b5c6',
    created_at: new Date('2026-12-03T01:02:03.000Z'),
    submitted_by: null,
    submitted_at: null,
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
    rules: rules as RateRule[],
  };
}

const rule = (zone: string, from: number, to: number, fee: bigint, step?: [number, bigint]) => ({
  zone,
  weight_from_g: from,
  weight_to_g: to,
  fee_vnd: fee,
  step_g: step ? step[0] : null,
  step_fee_vnd: step ? step[1] : null,
});

test('AC-RATE-02-01 stored rows read back as the submitted GOLD-1 structure', () => {
  // Stored out of order on purpose: the read orders zones by vocabulary and brackets by weight.
  const row = storedRow([
    rule('INTER_REGION', 500, 1000, 35000n),
    rule('INTRA_PROVINCE', 1000, 2000, 22000n, [500, 2500n]),
    rule('INTRA_PROVINCE', 0, 500, 15000n),
    rule('INTER_REGION', 0, 500, 30000n),
    rule('INTRA_PROVINCE', 500, 1000, 18000n),
  ]);
  const view = toRateVersion(row);
  const expectedZones = GOLD_1.zones.map((z) => ({ extra_step: null, ...z }));
  assert.deepEqual(view.zones, expectedZones);
  assert.equal(view.effective_from, '2027-01-01');
  assert.equal(view.effective_to, null);
  assert.equal(view.status, 'DRAFT');
});

test('AC-RATE-02-06 a stored amount beyond 2^53-1 fails closed instead of losing VND', () => {
  const row = storedRow([rule('SPECIAL', 0, 500, 9_007_199_254_740_993n)]);
  assert.throws(
    () => toRateVersion(row),
    (err: unknown) =>
      err instanceof CanonicalApiException && err.getStatus() === 500 && err.retryable === false
  );
});

function run(exception: unknown) {
  const sent: { status?: number; body?: Record<string, unknown>; headers: Record<string, string> } =
    { headers: {} };
  const res = {
    headersSent: false,
    statusCode: 0,
    setHeader(name: string, value: string) {
      sent.headers[name.toLowerCase()] = value;
    },
    end(text: string) {
      sent.status = res.statusCode;
      sent.body = JSON.parse(text);
    },
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId: 'corr-unit-1', headers: {} }),
      getResponse: () => res,
    }),
  } as unknown as ArgumentsHost;
  new RateVersionsExceptionFilter().catch(exception, host);
  return sent;
}

test('AC-RATE-02-06 every error carries the canonical envelope; non-HTTP errors give no detail', () => {
  const canonical = run(new CanonicalApiException(404, 'NOT_FOUND', 'x'));
  assert.equal(canonical.status, 404);
  assert.deepEqual(canonical.body?.meta, { correlation_id: 'corr-unit-1' });
  assert.equal(canonical.headers['cache-control'], 'private, no-store');

  const session = run(new CanonicalApiException(401, 'SESSION_INVALID', 'x'));
  assert.equal((session.body?.error as { next_action?: string }).next_action, 'LOGIN');

  const original = console.error;
  console.error = () => undefined;
  try {
    const crash = run(new Error('relation "rate_rules" SECRET-MARKER'));
    assert.equal(crash.status, 500);
    assert.equal((crash.body?.error as { code: string }).code, 'INTERNAL_ERROR');
    assert.doesNotMatch(JSON.stringify(crash.body), /SECRET-MARKER|rate_rules|stack/);
  } finally {
    console.error = original;
  }
});
