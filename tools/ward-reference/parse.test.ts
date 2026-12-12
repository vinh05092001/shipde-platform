import { expect, test } from 'bun:test';
import { planWardPoints } from './parse';

const ward = (code: string, lat: unknown, lon: unknown) => ({
  id: code,
  level: 2,
  code: { id: code, iso: null },
  geo: { lat, lon },
});

test('reads published fields, preserves zeroes and reports unusable or unmatched codes', () => {
  const rows = [
    ward('00004', '21.04', '105.836'),
    ward('00008', null, '105.9'),
    ward('00009', '21.1', '105.9'),
  ];
  expect(planWardPoints(rows, new Set(['00004', '00008', '00011']))).toEqual({
    points: [{ ward_code: '00004', latitude: '21.040000', longitude: '105.836000' }],
    unmatched: ['00009'],
    missingCoordinates: ['00008'],
    missingCodes: ['00008', '00011'],
  });
});

test('refuses the wrong format, mismatched code and duplicate rows; never guesses a centroid', () => {
  const item = ward('00004', '21.04', '105.836');
  const refs = new Set(['00004']);
  expect(() => planWardPoints({ data: [item] }, refs)).toThrow('INVALID_WARD_DATASET');
  expect(() => planWardPoints([{ ...item, id: '00005' }], refs)).toThrow(
    'INVALID_OR_DUPLICATE_WARD_CODE'
  );
  expect(() => planWardPoints([item, item], refs)).toThrow('INVALID_OR_DUPLICATE_WARD_CODE');
  expect(planWardPoints([ward('00004', '105.836', '21.04')], refs).missingCoordinates).toEqual([
    '00004',
  ]);
});
