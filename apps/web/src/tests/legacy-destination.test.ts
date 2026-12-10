import assert from 'node:assert/strict';
import {
  consoleResultDestination,
  legacyDestination,
} from '../components/shell/legacy-destination';

const go = (search: string) => {
  const query = new URLSearchParams(search);
  return legacyDestination(query.get('view') ?? '', query);
};

// Views with a live screen move there and keep their filters.
assert.equal(go('view=exceptions&max_age_hours=24'), '/exceptions?max_age_hours=24');
assert.equal(go('view=reconciliation'), '/reconciliation/audit-dashboard');
assert.equal(go('view=claims'), '/search?type=CASE');
assert.equal(go('view=settings'), '/settings/shop');
assert.equal(go('view=settings&section=integrations'), '/settings/carriers');
assert.equal(go('view=admin_matrix'), '/admin/catalog');
assert.equal(go('view=admin_unmapped'), '/admin/tracking-status-mappings');

// The prototype views that showed sample figures open the live screens instead.
assert.equal(go('view=dashboard'), '/dashboard');
assert.equal(go('view=shipments&period=7d'), '/shipments?period=7d');
assert.equal(go('view=three_ledgers'), '/reconciliation/cod-dashboard');

// The live returns workspace stays on the console; unknown views have no destination.
for (const view of ['returns', '', 'unknown']) {
  assert.equal(go(`view=${view}`), null, view);
}

// Console search results open live entity screens.
assert.equal(
  consoleResultDestination({ type: 'WAYBILL', code: 'GHN1', url: '/shipments/s-1' }),
  '/shipments/s-1/tracking'
);
assert.equal(
  consoleResultDestination({ type: 'CASE', code: 'C-1', url: '/exceptions/c-1' }),
  '/exceptions/c-1/assignment'
);
assert.equal(
  consoleResultDestination({ type: 'TRANSACTION', code: 'TX 1', url: '/discrepancies/d-1' }),
  '/search?type=TRANSACTION&q=TX+1'
);
assert.equal(
  consoleResultDestination({ type: 'ORDER', code: 'O-1', url: '/orders/o-1' }),
  '/orders/o-1'
);

// Only same-origin paths are followed; anything else falls back to the search page.
for (const url of [
  '//evil.example/x',
  '/\\evil.example',
  'https://evil.example',
  'javascript:x',
  '',
]) {
  assert.equal(consoleResultDestination({ type: 'ORDER', code: 'O 1', url }), '/search?q=O+1', url);
}

console.log('PASS: legacy console bookmarks and search results open live screens');
