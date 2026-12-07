import assert from 'node:assert/strict';
import { test } from 'node:test';
import { previewOrderAddress } from './preview-order-address';

const input = { province: 'TP HCM', district: 'Quận 1', ward: 'Bến Nghé' };
const miss = {
  status: 'NOT_FOUND',
  reference_version: 'version-1',
  unmatched_level: 'DISTRICT',
  requires_confirmation: false,
  candidates: [],
};
const ward = {
  province: { code: '79', name: 'TP HCM' },
  district: null,
  ward: { code: '26734', name: 'Phường Bến Nghé' },
};
const match = { ...miss, status: 'MATCHED', unmatched_level: null, candidates: [ward] };

test('only a same-version ward directly under the province resolves a two-tier district miss', async () => {
  const transport = globalThis.fetch;
  try {
    for (const [second, expected] of [
      [match, match],
      [{ ...match, reference_version: 'version-2' }, miss],
      [{ ...match, candidates: [{ ...ward, district: { code: '760', name: 'Quận 1' } }] }, miss],
    ] as const) {
      const bodies: unknown[] = [];
      globalThis.fetch = async (_, init) => {
        bodies.push(JSON.parse(String(init?.body)));
        return Response.json({ data: bodies.length === 1 ? miss : second });
      };
      assert.deepEqual(await previewOrderAddress(input), expected);
      assert.deepEqual(bodies, [input, { province: input.province, ward: input.ward }]);
    }
  } finally {
    globalThis.fetch = transport;
  }
});

test('an inconsistent MATCHED response cannot select the first of multiple candidates', async () => {
  const transport = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ data: { ...match, candidates: [ward, ward] } });
  try {
    await assert.rejects(previewOrderAddress(input), { status: 200 });
  } finally {
    globalThis.fetch = transport;
  }
});
