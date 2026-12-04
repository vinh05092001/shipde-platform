import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { isPublishRequest } from './publish-body';
import { MAX_ENTRIES, parsePublishInput } from './publish-input';

const now = new Date('2026-12-04T03:00:00.000Z');
const valid = {
  carrier_code: 'GHN',
  version: 'GHN-2026-12',
  effective_from: '2026-12-05T00:00:00+07:00',
  source: 'GHN partner notice',
  evidence_ref: 'ticket 42',
  entries: [
    { raw_status: 'delivery_fail', canonical_status: 'DELIVERY_FAILED' },
    { raw_status: 'Đang giao hàng', canonical_status: 'OUT_FOR_DELIVERY' },
  ],
};
const parse = (body: unknown) => parsePublishInput(JSON.stringify(body), now);
const reasons = (body: unknown) =>
  (parse(body).fields ?? []).map((f) => `${f.field}:${f.code}`).sort();

test('AC-TRK-03-09: a complete publication parses exactly, keys kept as sent', () => {
  const { input } = parse(valid);
  assert.deepEqual(input, {
    carrierCode: 'GHN',
    version: 'GHN-2026-12',
    effectiveFrom: new Date('2026-12-04T17:00:00.000Z'),
    source: 'GHN partner notice',
    evidenceRef: 'ticket 42',
    entries: [
      { rawStatus: 'delivery_fail', canonicalStatus: 'DELIVERY_FAILED' },
      { rawStatus: 'Đang giao hàng', canonicalStatus: 'OUT_FOR_DELIVERY' },
    ],
  });
  // Without a start the service uses its own current instant (D11).
  const { effective_from: _omit, ...noStart } = valid;
  assert.equal(parse(noStart).input?.effectiveFrom, null);
});

test('AC-TRK-03-09: an entry outside the taxonomy or a repeated key refuses the whole version', () => {
  const entries = [
    { raw_status: 'a', canonical_status: 'UNKNOWN' },
    { raw_status: 'b', canonical_status: 'DRAFT' },
    { raw_status: 'c', canonical_status: 'delivered' },
    { raw_status: 'd', canonical_status: 'DELIVERED' },
    { raw_status: 'd', canonical_status: 'RETURNED' },
    { raw_status: ' \t', canonical_status: 'DELIVERED' },
    { raw_status: 'e', canonical_status: 'DELIVERED', note: 'x' },
    'f',
  ];
  assert.deepEqual(reasons({ ...valid, entries }), [
    'entries[0].canonical_status:NOT_IN_TAXONOMY',
    'entries[1].canonical_status:NOT_IN_TAXONOMY',
    'entries[2].canonical_status:NOT_IN_TAXONOMY',
    'entries[4].raw_status:DUPLICATE',
    'entries[5].raw_status:INVALID_FORMAT',
    'entries[6]:UNKNOWN_FIELD',
    'entries[7]:INVALID_TYPE',
  ]);
  // Case and spacing are different keys (D4), so these are not duplicates.
  const variants = [
    { raw_status: 'delivered', canonical_status: 'DELIVERED' },
    { raw_status: 'Delivered', canonical_status: 'DELIVERED' },
    { raw_status: 'delivered ', canonical_status: 'DELIVERED' },
  ];
  assert.equal(parse({ ...valid, entries: variants }).input?.entries.length, 3);
});

test('AC-TRK-03-09: provenance, carrier, start and shape are checked without echoing values', () => {
  const bad = {
    carrier_code: 'VTP',
    version: ' ',
    effective_from: '2026-12-04T02:59:59Z',
    source: 'x'.repeat(201),
    evidence_ref: 7,
    entries: [],
    secret_member: '0912345678',
  };
  const res = parse(bad);
  assert.deepEqual(reasons(bad), [
    'body:UNKNOWN_FIELD',
    'carrier_code:INVALID_FORMAT',
    'effective_from:IN_PAST',
    'entries:INVALID_LENGTH',
    'evidence_ref:INVALID_TYPE',
    'source:INVALID_FORMAT',
    'version:INVALID_FORMAT',
  ]);
  const text = JSON.stringify(res.fields);
  assert.ok(
    !text.includes('0912345678') && !text.includes('secret_member') && !text.includes('VTP')
  );
  assert.deepEqual(reasons({}), [
    'carrier_code:REQUIRED',
    'entries:REQUIRED',
    'evidence_ref:REQUIRED',
    'source:REQUIRED',
    'version:REQUIRED',
  ]);
  for (const text of [null, undefined, '', '[]', '{"carrier_code":', '"GHN"']) {
    assert.deepEqual(parsePublishInput(text, now).fields, [
      { field: 'body', code: 'INVALID_FORMAT', message: 'Nội dung phải là một đối tượng JSON' },
    ]);
  }
  const many = Array.from({ length: MAX_ENTRIES + 1 }, (_, i) => ({
    raw_status: String(i),
    canonical_status: 'IN_TRANSIT',
  }));
  assert.deepEqual(reasons({ ...valid, entries: many }), ['entries:INVALID_LENGTH']);
  assert.deepEqual(reasons({ ...valid, effective_from: '2026-02-30T00:00:00Z' }), [
    'effective_from:INVALID_FORMAT',
  ]);
});

test('AC-TRK-03-09: the body reader takes only POST on the publish path', () => {
  assert.equal(isPublishRequest('POST', '/api/v1/admin/tracking-status-mappings/versions'), true);
  assert.equal(
    isPublishRequest('POST', '/API/v1/admin/tracking-status-mappings/versions/?x=1'),
    true
  );
  assert.equal(isPublishRequest('GET', '/api/v1/admin/tracking-status-mappings/versions'), false);
  assert.equal(isPublishRequest('POST', '/api/v1/tracking/status-mappings/resolve'), false);
  assert.equal(
    isPublishRequest('POST', '/api/v1/admin/tracking-status-mappings/versions/x'),
    false
  );
});
