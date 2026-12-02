import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import { foldText, matchKeys, stripUnitPrefix } from './address-text';
import { parseAddressInput } from './address-input';
import { MAX_CANDIDATES, normalizeAddress } from './normalize';
import type { ReferenceUnit } from './reference-units';

const codes = (input: Parameters<typeof normalizeAddress>[0]) =>
  normalizeAddress(input).candidates.map((c) =>
    [c.province.code, c.district?.code ?? '-', c.ward?.code ?? '-'].join('/')
  );

test('AC-ADR-01-01: folding removes diacritics, case, punctuation, extra spaces and zero padding', () => {
  const precomposed = foldText('  PHƯỜNG   Bến  Nghé ');
  const decomposed = foldText('Phường Bến Nghé'.normalize('NFD'));
  assert.equal(precomposed, 'phuong ben nghe');
  assert.equal(decomposed, precomposed);
  assert.equal(foldText('Đà Nẵng'), 'da nang');
  assert.equal(foldText('Bà Rịa - Vũng Tàu'), 'ba ria vung tau');
  assert.equal(foldText('Phường 05'), 'phuong 5');
  assert.equal(foldText('\tHồ Chí\nMinh'), 'ho chi minh');
  assert.deepEqual(codes({ province: 'HÀ NỘI', district: 'ba   đình', ward: 'phuc xa' }), [
    '01/001/00001',
  ]);
});

test('AC-ADR-01-02: abbreviated unit prefixes resolve to the same units as full names', () => {
  assert.equal(stripUnitPrefix(foldText('TP. Hồ Chí Minh')), 'ho chi minh');
  assert.equal(stripUnitPrefix(foldText('Q1')), '1');
  assert.equal(stripUnitPrefix(foldText('Q.01')), '1');
  assert.equal(stripUnitPrefix(foldText('P.5')), '5');
  // A name that begins like a prefix still keeps its unstripped key.
  assert.ok(matchKeys('Xa La').has('xa la'));
  const full = codes({
    province: 'Thành phố Hồ Chí Minh',
    district: 'Quận 1',
    ward: 'Phường Bến Nghé',
  });
  assert.deepEqual(full, ['79/760/26740']);
  for (const province of ['Tp HCM', 'TP.HCM', 'TPHCM', 'tp. hồ chí minh', 'Sài Gòn', 'hcm']) {
    for (const district of ['Q.1', 'Q1', 'q 01', 'Quan 1']) {
      assert.deepEqual(codes({ province, district, ward: 'P. Bến Nghé' }), full, province);
    }
  }
  assert.deepEqual(codes({ province: 'TP HCM', district: 'H. Củ Chi', ward: 'TT. Củ Chi' }), [
    '79/783/27496',
  ]);
  assert.deepEqual(codes({ province: 'HN', district: 'Q. Ba Đình', ward: 'P.Trúc Bạch' }), [
    '01/001/00004',
  ]);
});

test('AC-ADR-01-03: a unique complete input matches once with canonical codes and names', () => {
  const input = { province: 'tp hcm', district: 'q3', ward: 'phuong 02' };
  const first = normalizeAddress(input);
  assert.deepEqual(first, {
    status: 'MATCHED',
    requires_confirmation: false,
    unmatched_level: null,
    candidates: [
      {
        province: { code: '79', name: 'Thành phố Hồ Chí Minh' },
        district: { code: '770', name: 'Quận 3' },
        ward: { code: '27142', name: 'Phường 2' },
      },
    ],
    reference_version: 'A1-SEED-1',
  });
  assert.deepEqual(normalizeAddress(input), first);
  // Province only, or province and district, match at the levels given.
  assert.deepEqual(codes({ province: 'Đà Nẵng' }), ['48/-/-']);
  assert.deepEqual(codes({ province: 'Đà Nẵng', district: 'Hải Châu', ward: null }), ['48/492/-']);
});

test('AC-ADR-01-04: several candidates require confirmation and are never auto-picked', () => {
  const result = normalizeAddress({ province: 'HCM', ward: 'P.2' });
  assert.equal(result.status, 'AMBIGUOUS');
  assert.equal(result.requires_confirmation, true);
  assert.equal(result.unmatched_level, null);
  assert.deepEqual(codes({ province: 'HCM', ward: 'P.2' }), ['79/770/27142', '79/774/27310']);
  assert.deepEqual(
    codes({ province: 'HCM', ward: '  p 2 ' }),
    codes({ province: 'HCM', ward: 'P.2' })
  );
  // A vague input is bounded.
  const many: ReferenceUnit[] = [
    { code: 'P', level: 'PROVINCE', type: 'Tỉnh', name: 'Thử', parent: null },
    ...Array.from({ length: 15 }, (_, i) => ({
      code: `W${String(i).padStart(2, '0')}`,
      level: 'WARD' as const,
      type: 'Xã',
      name: 'Giống',
      parent: 'P',
    })),
  ];
  const bounded = normalizeAddress({ province: 'Thử', ward: 'Giống' }, many);
  assert.equal(bounded.candidates.length, MAX_CANDIDATES);
  assert.equal(bounded.candidates[0].district, null);
  assert.equal(bounded.requires_confirmation, true);
});

test('AC-ADR-01-05: unmatched or mismatched units report the first unmatched level', () => {
  const missing = (input: Parameters<typeof normalizeAddress>[0]) => {
    const result = normalizeAddress(input);
    assert.deepEqual(result.candidates, []);
    assert.equal(result.status, 'NOT_FOUND');
    assert.equal(result.requires_confirmation, false);
    return result.unmatched_level;
  };
  assert.equal(missing({ province: 'Atlantis', district: 'Q1', ward: 'Bến Nghé' }), 'PROVINCE');
  // A Ho Chi Minh City district under Hanoi, and a Hanoi ward under District 1, do not leak.
  assert.equal(missing({ province: 'Hà Nội', district: 'Quận 1' }), 'DISTRICT');
  assert.equal(missing({ province: 'HCM', district: 'Q1', ward: 'Phúc Xá' }), 'WARD');
  assert.equal(missing({ province: 'HCM', district: 'Q5', ward: 'Bến Nghé' }), 'WARD');
});

test('AC-ADR-01-08: the preview body accepts only bounded province, district and ward text', () => {
  assert.deepEqual(parseAddressInput({ province: 'HCM' }), {
    input: { province: 'HCM', district: null, ward: null },
  });
  assert.equal(parseAddressInput({ province: 'ồ'.repeat(128), ward: null }).fields, undefined);
  const rejected = (body: unknown) =>
    parseAddressInput(body).fields?.map((f) => `${f.field}:${f.code}`);
  assert.deepEqual(rejected(null), ['body:INVALID_TYPE']);
  assert.deepEqual(rejected([]), ['body:INVALID_TYPE']);
  assert.deepEqual(rejected({ ward: 'P1' }), ['province:REQUIRED']);
  assert.deepEqual(rejected({ province: '   ' }), ['province:REQUIRED']);
  assert.deepEqual(rejected({ province: 'HCM', street: '1 Lê Lợi' }), ['street:UNKNOWN_FIELD']);
  assert.deepEqual(rejected({ province: 'HCM', district: 7 }), ['district:INVALID_TYPE']);
  assert.deepEqual(rejected({ province: 'x'.repeat(129) }), ['province:TOO_LONG']);
});
