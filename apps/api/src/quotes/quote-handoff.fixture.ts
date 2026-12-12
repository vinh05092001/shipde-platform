import assert from 'node:assert/strict';
import type { components } from '@shipde/contracts';

export function assertComparisonFacts(
  data: components['schemas']['QuoteComparisonResponse']['data'],
  quotedId: string,
  refusedId: string
) {
  const failure = data.results.find((r) => r.carrier_account_id === refusedId);
  assert.equal(failure?.availability, 'UNKNOWN_ERROR');
  assert.equal(failure.reason_code, 'PROVIDER_ERROR');
  assert.equal(failure.refusal_message, 'Cân nặng không hợp lệ');
  assert.deepEqual(failure.options, []);
  const eco = data.options.find(
    (o) => o.carrier_account_id === quotedId && o.service_code === 'ECO'
  );
  assert.ok(eco);
  const unknown = {
    status: 'UNVERIFIED',
    source: 'GHN · shipping-order/fee · sandbox',
    reason: 'Hãng chỉ xác nhận cả tuyến',
  };
  assert.deepEqual(eco.handoff, { delivery: unknown, pickup: unknown, dropoff: unknown });
  assert.equal(eco.vat_included, false);
  assert.deepEqual(eco.fees, [{ code: 'BASE_FREIGHT', amount_vnd: 20000 }]);
  const raw = data.results.find((r) => r.carrier_account_id === quotedId);
  assert.equal(eco.fetched_at, raw?.options[0].normalized?.received_at);
  assert.ok(Date.parse(eco.fetched_at) < Date.parse(data.compared_at));
}
