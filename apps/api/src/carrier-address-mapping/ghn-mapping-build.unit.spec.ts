import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildMapping, rows } from './ghn-mapping-build';
import { dumpMasterData } from './ghn-master-data-dump';
import { parseMappingSnapshot, sha256Hex } from './mapping-snapshot';
import { buildResolution } from './resolution';

const bytes = Buffer.from(
  JSON.stringify({
    provinces: [
      { code: '01', name: 'Hà Nội', full_name: 'Thành phố Hà Nội' },
      { code: '79', name: 'Hồ Chí Minh', full_name: 'Thành phố Hồ Chí Minh' },
    ],
    wards: [
      { code: '00001', name: 'Phúc Xá', full_name: 'Phường Phúc Xá', province_code: '01' },
      { code: '00002', name: 'Đông Anh', full_name: 'Xã Đông Anh', province_code: '01' },
      { code: '00003', name: 'Không Có', full_name: 'Đặc khu Không Có', province_code: '01' },
      { code: '00004', name: 'Trùng Tên', full_name: 'Phường Trùng Tên', province_code: '01' },
      { code: '00005', name: 'Trùng Tên', full_name: 'Xã Trùng Tên', province_code: '01' },
    ],
  })
);
const source = {
  source: 'fixture',
  datasetVersion: 'v2.1.0',
  expectedSha256: sha256Hex(bytes),
  importer: 'test',
};
const meta = { version: 'ghn-test', effectiveFrom: '2030-01-01T00:00:00Z', effectiveTo: null };
const legacy = {
  provinces: [{ ProvinceID: 201, ProvinceName: 'Thành phố Hà Nội' }],
  districts: {
    '201': [
      { DistrictID: 100, ProvinceID: 201 },
      { DistrictID: 101, ProvinceID: 201 },
    ],
  },
  wards: {
    '100': [{ WardCode: '0009', WardName: 'Tên cũ', NameExtension: ['Phuc Xa'] }],
    '101': [{ WardCode: 'X10', WardName: 'Phường Phúc Xá' }],
  },
};
const v3 = {
  provinces: [
    { _id: 10, name: 'Ha Noi', type: 'province', parent_id: 1, status: 1 },
    { _id: 20, name: 'Thành phố Hồ Chí Minh', type: 'province', parent_id: 1, status: 1 },
  ],
  wards: {
    '10': [
      {
        _id: 1001,
        name: 'Tên khác',
        extension_names: ['Phường Phúc Xá'],
        type: 'ward',
        parent_id: 10,
        status: 1,
      },
      { _id: 1002, name: 'Xã Đông Anh', type: 'ward', parent_id: 10, status: 1 },
      { _id: 1003, name: 'Thị trấn Đông Anh', type: 'ward', parent_id: 10, status: 1 },
      { _id: 1004, name: 'Đặc khu Không Có', type: 'ward', parent_id: 10, status: 2 },
      { _id: 1005, name: 'Phường Trùng Tên', type: 'ward', parent_id: 10, status: 1 },
    ],
    '20': [{ _id: 2001, name: 'Phường Phúc Xá', type: 'ward', parent_id: 20, status: 1 }],
  },
};

test('pins canonical bytes, respects province boundaries and never emits ambiguous IDs', () => {
  const { snapshotBytes, report } = buildMapping(bytes, source, legacy, v3, meta);
  assert.ok(snapshotBytes);
  assert.deepEqual(
    parseMappingSnapshot(snapshotBytes, {
      source: 'test',
      expectedSha256: sha256Hex(snapshotBytes),
    }).entries,
    [
      { level: 'PROVINCE', canonicalCode: '01', carrierIdentifier: '10' },
      { level: 'PROVINCE', canonicalCode: '79', carrierIdentifier: '20' },
      { level: 'WARD', canonicalCode: '00001', carrierIdentifier: '1001' },
    ]
  );
  assert.deepEqual(
    report.unresolved.map((r) => [r.code, r.reason]),
    [
      ['00002', 'AMBIGUOUS'],
      ['00003', 'UNMATCHED'],
      ['00004', 'AMBIGUOUS'],
      ['00005', 'AMBIGUOUS'],
    ]
  );
  assert.throws(
    () => buildMapping(bytes, { ...source, expectedSha256: '0'.repeat(64) }, legacy, v3, meta),
    /CHECKSUM_MISMATCH/
  );
});

test('existing resolver passes the two-tier ward unchanged and never looks up a district', () => {
  const { snapshotBytes } = buildMapping(bytes, source, legacy, v3, meta);
  assert.ok(snapshotBytes);
  const parsed = parseMappingSnapshot(snapshotBytes, {
    source: 'test',
    expectedSha256: sha256Hex(snapshotBytes),
  });
  const result = buildResolution(
    {
      carrierCode: 'GHN',
      province: '01',
      district: null,
      ward: '00001',
      at: parsed.effectiveFrom,
    },
    parsed,
    parsed.entries
  );
  assert.equal(result.status, 'MAPPED');
  assert.equal(result.district, null);
  assert.equal(result.ward?.carrier_identifier, '1001');
});

test('legacy-only dump reports district-scoped raw codes and never treats them as v3 IDs', () => {
  const { snapshotBytes, report } = buildMapping(bytes, source, legacy, null, meta);
  assert.equal(snapshotBytes, null);
  const ward = report.unresolved.find((r) => r.code === '00001');
  assert.ok(ward);
  assert.equal(ward.reason, 'TWO_TIER_SOURCE_REQUIRED');
  assert.deepEqual(
    ward.legacy_candidates.map((c) => [c.district_id, c.id]),
    [
      ['100', '0009'],
      ['101', 'X10'],
    ]
  );
});

test('rejects incomplete dumps and a v3 ward under the wrong parent', () => {
  assert.throws(
    () => buildMapping(bytes, source, { ...legacy, wards: {} }, v3, meta),
    /Missing or unexpected GHN parent group/
  );
  assert.throws(
    () =>
      buildMapping(
        bytes,
        source,
        legacy,
        { ...v3, wards: { ...v3.wards, '20': v3.wards['10'] } },
        meta
      ),
    /another province/
  );
});

test('dumper uses only approved HTTPS GET endpoints, including all parent scopes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ghn-mapping-'));
  const env = {
    GHN_TOKEN: 'synthetic-only',
    GHN_SHOP_ID: '123',
    GHN_API_BASE_URL: 'https://dev-online-gateway.ghn.vn',
  };
  const paths: string[] = [];
  const request = (async (input: URL, init: RequestInit) => {
    assert.equal(input.origin, env.GHN_API_BASE_URL);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(new Headers(init.headers).get('Token'), env.GHN_TOKEN);
    assert.equal(new Headers(init.headers).get('ShopId'), env.GHN_SHOP_ID);
    const key = input.pathname.replace('/shiip/public-api', '');
    paths.push(key + input.search);
    let data: unknown;
    switch (key) {
      case '/master-data/province':
        data = legacy.provinces;
        break;
      case '/master-data/district':
        data = legacy.districts['201'];
        break;
      case '/master-data/ward':
        data = legacy.wards[input.searchParams.get('district_id') as '100' | '101'];
        break;
      case '/v3/master-data/province/all':
        data = v3.provinces;
        break;
      case '/v3/master-data/ward/all-by-province-id':
        data = v3.wards[input.searchParams.get('province_id') as '10' | '20'];
        break;
      default:
        assert.fail('Unexpected endpoint');
    }
    return Response.json({ code: 200, data });
  }) as typeof fetch;
  try {
    await assert.rejects(
      dumpMasterData(
        [join(dir, 'bad')],
        { ...env, GHN_API_BASE_URL: 'https://example.invalid' },
        request
      ),
      /official GHN/
    );
    assert.equal(paths.length, 0);
    await dumpMasterData([join(dir, 'out')], env, request);
    assert.deepEqual(paths, [
      '/master-data/province',
      '/master-data/district?province_id=201',
      '/master-data/ward?district_id=100',
      '/master-data/ward?district_id=101',
      '/v3/master-data/province/all?offset=0&limit=200',
      '/v3/master-data/ward/all-by-province-id?province_id=10&offset=0&limit=200',
      '/v3/master-data/ward/all-by-province-id?province_id=20&offset=0&limit=200',
    ]);
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'out/v3-wards.json'), 'utf8')), v3.wards);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a GHN parent with no children answers data null and reads as an empty list', () => {
  assert.deepEqual(rows({ code: 200, message: 'Success', data: null }), []);
  assert.throws(() => rows({ code: 400, data: null }), /Invalid GHN envelope/);
});

test('a folded tie is broken by the exact diacritics, never by guessing', () => {
  const units = new TextEncoder().encode(
    JSON.stringify({
      provinces: [{ code: '19', name: 'Thái Nguyên', full_name: 'Tỉnh Thái Nguyên' }],
      wards: [
        { code: '02143', name: 'Văn Lang', full_name: 'Xã Văn Lang', province_code: '19' },
        { code: '05665', name: 'Văn Lăng', full_name: 'Xã Văn Lăng', province_code: '19' },
      ],
    })
  );
  const twoTier = {
    provinces: [{ _id: 19, name: 'Tỉnh Thái Nguyên', type: 'province', parent_id: 1, status: 1 }],
    wards: {
      '19': [
        { _id: 1005000, name: 'Xã Văn Lang', type: 'ward', parent_id: 19, status: 1 },
        { _id: 1004957, name: 'Xã Văn Lăng', type: 'ward', parent_id: 19, status: 1 },
      ],
    },
  };
  const { report, snapshotBytes } = buildMapping(
    units,
    { ...source, expectedSha256: sha256Hex(units) },
    { provinces: [], districts: {}, wards: {} },
    twoTier,
    meta
  );
  assert.deepEqual(report.unresolved, []);
  assert.ok(snapshotBytes);
  const entries = parseMappingSnapshot(snapshotBytes, {
    source: 'test',
    expectedSha256: sha256Hex(snapshotBytes),
  }).entries.filter((e) => e.level === 'WARD');
  assert.deepEqual(
    entries.map((e) => [e.canonicalCode, e.carrierIdentifier]),
    [
      ['02143', '1005000'],
      ['05665', '1004957'],
    ]
  );
});
