import assert from 'node:assert/strict';
import { decodeRevisionList } from '../features/admin-catalog/catalog-api';

// FEAT-ADM-01 Slice B, D14: strict decode of the catalog revision inventory (pure, no browser).
const CORR = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
const LIVE = 'CATALOG-2026-10-31';

function item(revision: string, over: Record<string, unknown> = {}) {
  return {
    catalog_revision: revision,
    live: revision === LIVE,
    counts: {
      carriers: 4,
      services: 12,
      statuses: 20,
      fee_components: 6,
      mappings: 30,
      unmapped_mappings: 2,
    },
    ...over,
  };
}

function body(data: unknown[], meta: Record<string, unknown> = {}) {
  return { data, meta: { correlation_id: CORR, live_revision: LIVE, truncated: false, ...meta } };
}

const many = (n: number) =>
  Array.from({ length: n }, (_, i) => item(`CATALOG-2030-01-${String(i).padStart(3, '0')}`));
const withCounts = (counts: Record<string, unknown>) =>
  body([item(LIVE, { counts: { ...item(LIVE).counts, ...counts } })]);

// Baselines that must keep decoding.
const ok = decodeRevisionList(body([item('CATALOG-2026-12-01'), item(LIVE)]));
assert.ok(ok);
assert.deepEqual(
  ok.items.map((i) => i.catalog_revision),
  ['CATALOG-2026-12-01', LIVE],
  'server order is kept'
);
assert.equal(ok.liveRevision, LIVE);
assert.equal(ok.correlationId, CORR);
assert.equal(ok.truncated, false);
assert.ok(decodeRevisionList(body([])), 'empty catalog');
assert.ok(decodeRevisionList(body([item('CATALOG-2026-12-01')])), 'live revision without rows');
assert.ok(decodeRevisionList(body(many(100), { truncated: true })), 'truncated at the limit');
assert.ok(decodeRevisionList(body(many(100))), 'exactly the limit, not truncated');
assert.ok(decodeRevisionList(withCounts({ mappings: 0, unmapped_mappings: 0 })), 'zero counts');

// Closed schema: extra or missing keys anywhere are off-contract.
const off: [string, unknown][] = [
  ['not an object', null],
  ['extra top-level key', { ...body([]), error: {} }],
  ['extra meta key', body([], { page: 1 })],
  ['missing meta key', { data: [], meta: { correlation_id: CORR, live_revision: LIVE } }],
  ['extra item key', body([{ ...item(LIVE), rows: [] }])],
  ['extra count key', withCounts({ calendars: 1 })],
  ['missing count key', body([{ ...item(LIVE), counts: { carriers: 1 } }])],
];
// D14 value rules.
off.push(
  ['negative count', withCounts({ carriers: -1 })],
  ['fractional count', withCounts({ services: 1.5 })],
  ['string count', withCounts({ statuses: '3' })],
  ['unmapped above mappings', withCounts({ mappings: 1, unmapped_mappings: 2 })],
  ['live flag on another revision', body([item('CATALOG-2026-12-01', { live: true })])],
  ['live revision not flagged', body([item(LIVE, { live: false })])],
  ['empty revision', body([item('')])],
  ['revision past the column length', body([item(`CATALOG-${'9'.repeat(40)}`)])],
  ['revision with a space', body([item('CATALOG 2026')])],
  ['duplicate revision', body([item(LIVE), item(LIVE)])],
  ['more than the limit', body(many(101), { truncated: true })],
  ['truncated below the limit', body(many(99), { truncated: true })],
  ['truncated not boolean', body([], { truncated: 'false' })],
  ['empty live revision', body([], { live_revision: '' })],
  ['missing correlation', body([], { correlation_id: '' })],
  ['correlation with a newline', body([], { correlation_id: 'a\nb' })]
);
for (const [name, value] of off) assert.equal(decodeRevisionList(value), null, name);

console.log('admin-catalog-revisions-decode: all assertions passed');
