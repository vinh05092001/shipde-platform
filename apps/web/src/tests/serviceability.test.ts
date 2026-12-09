import assert from 'node:assert/strict';
import {
  buildServiceabilityInput,
  decodeServiceabilityResult,
  serverFieldErrors,
} from '../features/serviceability/serviceability-api';

// A 400's field errors map onto the form fields they name; unknown fields are dropped.
assert.deepEqual(
  serverFieldErrors({
    error: {
      code: 'VALIDATION_ERROR',
      fields: [
        { field: 'destination.ward_code', code: 'NOT_FOUND' },
        { field: 'body', code: 'INVALID_TYPE' },
        { field: 'parcel.weight_g', code: 'OUT_OF_RANGE' },
      ],
    },
  }),
  [
    { field: 'destWard', code: 'NOT_FOUND' },
    { field: 'weightG', code: 'OUT_OF_RANGE' },
  ]
);
assert.deepEqual(serverFieldErrors(null), []);

const BASE_DRAFT = {
  originProvince: '79',
  originDistrict: '760',
  originWard: '',
  destProvince: '01',
  destDistrict: '',
  destWard: '',
  weightG: '1200',
  lengthCm: '',
  widthCm: '',
  heightCm: '',
  codVnd: '250000',
  goods: ['GENERAL' as const],
};

// Weight-only parcel omits dimensions cleanly
const weightOnly = buildServiceabilityInput(BASE_DRAFT);
assert.equal(weightOnly.ok, true);
if (weightOnly.ok) {
  assert.deepEqual(weightOnly.input.parcel, { weight_g: 1200 });
  assert.deepEqual(weightOnly.input.origin, { province_code: '79', district_code: '760' });
  assert.deepEqual(weightOnly.input.destination, { province_code: '01' });
}

// Partial dimensions rejected (D2 oneOf rule)
const partialDims = buildServiceabilityInput({ ...BASE_DRAFT, lengthCm: '20' });
assert.equal(partialDims.ok, false);

// Complete dimensions accepted
const withDims = buildServiceabilityInput({
  ...BASE_DRAFT,
  lengthCm: '20',
  widthCm: '15',
  heightCm: '10',
});
assert.equal(withDims.ok, true);
if (withDims.ok) {
  assert.deepEqual(withDims.input.parcel, {
    weight_g: 1200,
    length_cm: 20,
    width_cm: 15,
    height_cm: 10,
  });
}

// Valid mixed-availability result
const VALID_RESULT = {
  rules_version: 'AVL-A1-RULES-1',
  catalog_revision: 'cat-2026-12',
  options: [
    {
      carrier_account_id: '11111111-1111-4111-8111-111111111111',
      carrier_code: 'GHN',
      environment: 'SANDBOX',
      service_code: 'STANDARD',
      service_type: 'STANDARD',
      availability: 'AVAILABLE',
      reasons: [],
      input_hash: 'abcdef1234567890abcdef1234567890',
    },
    {
      carrier_account_id: '22222222-2222-4222-8222-222222222222',
      carrier_code: 'GHTK',
      environment: 'PRODUCTION',
      service_code: 'FAST',
      service_type: 'FAST',
      availability: 'UNKNOWN_ERROR',
      reasons: [{ code: 'CARRIER_TIMEOUT' }],
      input_hash: '1234567890abcdef1234567890abcdef',
    },
  ],
};

const decoded = decodeServiceabilityResult(VALID_RESULT);
assert.ok(decoded);
assert.equal(decoded.options.length, 2);

// Reject AVAILABLE with non-empty reasons or non-AVAILABLE with empty reasons
assert.equal(
  decodeServiceabilityResult({
    ...VALID_RESULT,
    options: [{ ...VALID_RESULT.options[0], reasons: [{ code: 'CARRIER_TIMEOUT' }] }],
  }),
  null
);
assert.equal(
  decodeServiceabilityResult({
    ...VALID_RESULT,
    options: [{ ...VALID_RESULT.options[1], reasons: [] }],
  }),
  null
);
assert.equal(decodeServiceabilityResult({ ...VALID_RESULT, extra: true }), null);

console.log('serviceability decode tests passed');
