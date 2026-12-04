import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { CarrierAddressReader } from '../carrier-address-mapping/carrier-address-gate';
import { buildResolution, type MappingEntryRow } from '../carrier-address-mapping/resolution';
import type { CarrierQuoteClient, QuoteAccount } from './carrier-quote-client';
import { LiveQuotesService } from './live-quotes.service';
import type { QuoteAddressIds } from './quote-address';
import { liveQuoteInput } from './quote-input';

const version = {
  version: 'SYNTH-1',
  effectiveFrom: new Date('2026-12-01T00:00:00.000Z'),
  effectiveTo: null,
  source: 'synthetic unit fixture',
};
const both: MappingEntryRow[] = [
  { level: 'PROVINCE', canonicalCode: '79', carrierIdentifier: 'P-79' },
  { level: 'DISTRICT', canonicalCode: '760', carrierIdentifier: 'D-760' },
  { level: 'WARD', canonicalCode: '26734', carrierIdentifier: 'W-26734' },
  { level: 'PROVINCE', canonicalCode: '01', carrierIdentifier: 'P-01' },
  { level: 'DISTRICT', canonicalCode: '001', carrierIdentifier: 'D-001' },
  { level: 'WARD', canonicalCode: '00001', carrierIdentifier: 'W-00001' },
];
/** GHN maps both ends; GHTK lacks the destination ward; VIETTEL_POST lacks the origin district; JT has no version. */
const byCarrier: Record<string, MappingEntryRow[] | null> = {
  GHN: both,
  GHTK: both.filter((e) => e.canonicalCode !== '00001'),
  VIETTEL_POST: both.filter((e) => e.canonicalCode !== '760'),
  JT: null,
};

test('AC-ADR-02-09: a quote asks only accounts whose carrier maps both ends; the rest name the level', async () => {
  const asked: { carrier: string; at: string; tx: unknown }[] = [];
  const tx = { snapshot: 'eligibility' };
  const read: CarrierAddressReader = async (t, q) => {
    asked.push({ carrier: q.carrierCode, at: q.at.toISOString(), tx: t });
    const entries = byCarrier[q.carrierCode];
    return buildResolution(q, entries ? version : null, entries ?? []);
  };
  const account = (carrier_code: QuoteAccount['carrier_code']): QuoteAccount => ({
    id: randomUUID(),
    merchant_id: randomUUID(),
    carrier_code,
    environment: 'sandbox',
  });
  const accounts = [
    account('JT'),
    account('GHN'),
    account('GHTK'),
    account('VIETTEL_POST'),
    account('GHN'),
  ];
  const calls: { id: string; address: QuoteAddressIds }[] = [];
  const client: CarrierQuoteClient = {
    async quote(a, _request, _signal, address) {
      calls.push({ id: a.id, address });
      return {
        kind: 'QUOTED',
        options: [{ service_code: 'STD', total_fee_vnd: 30000, expires_at: null }],
      };
    },
  };
  const db = { $transaction: (run: (t: unknown) => unknown) => run(tx) };
  const limits = { accountTimeoutMs: 1000, budgetMs: 8000 };
  const svc = new LiveQuotesService(db as never, {} as never, client, limits, read);
  (svc as unknown as { eligible: () => Promise<QuoteAccount[]> }).eligible = async () => accounts;
  const request = liveQuoteInput({
    origin: { province_code: '79', district_code: '760', ward_code: '26734' },
    destination: { province_code: '01', district_code: '001', ward_code: '00001' },
    parcel: { weight_gram: 500, declared_value_vnd: 0 },
    cod_amount_vnd: 0,
  });
  const receivedAt = Date.now();
  const { results } = await svc.quote({} as never, request, receivedAt);

  const view = results.map((r) => [
    r.carrier_code,
    r.availability,
    r.reason_code,
    r.options.length,
  ]);
  assert.deepEqual(view, [
    ['JT', 'UNKNOWN_ERROR', 'ADDRESS_MAPPING_UNAVAILABLE', 0],
    ['GHN', 'AVAILABLE', null, 1],
    ['GHTK', 'UNSUPPORTED', 'DESTINATION_WARD_NOT_MAPPED', 0],
    ['VIETTEL_POST', 'UNSUPPORTED', 'ORIGIN_DISTRICT_NOT_MAPPED', 0],
    ['GHN', 'AVAILABLE', null, 1],
  ]);
  assert.deepEqual(
    results.map((r) => r.carrier_account_id),
    accounts.map((a) => a.id)
  );
  // No carrier request for a refused carrier; the asked ones get the carrier's identifiers.
  assert.deepEqual(calls.map((c) => c.id).sort(), [accounts[1].id, accounts[4].id].sort());
  const ids = (p: string, d: string, w: string) => ({
    mapping_version: 'SYNTH-1',
    province: p,
    district: d,
    ward: w,
  });
  for (const c of calls)
    assert.deepEqual(c.address, {
      origin: ids('P-79', 'D-760', 'W-26734'),
      destination: ids('P-01', 'D-001', 'W-00001'),
    });
  // Resolved on the eligibility snapshot, at the receipt instant, once per end per carrier;
  // a carrier whose origin fails is not asked about its destination.
  const at = new Date(receivedAt).toISOString();
  assert.ok(asked.every((a) => a.tx === tx && a.at === at));
  assert.deepEqual(
    asked.map((a) => a.carrier),
    ['JT', 'GHN', 'GHN', 'GHTK', 'GHTK', 'VIETTEL_POST']
  );
});
