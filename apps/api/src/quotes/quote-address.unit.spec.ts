import 'reflect-metadata';
import { strict as assert } from 'node:assert';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import type { CarrierAddressReader } from '../carrier-address-mapping/carrier-address-gate';
import { buildResolution, type MappingEntryRow } from '../carrier-address-mapping/resolution';
import type { CarrierQuoteClient, QuoteAccount } from './carrier-quote-client';
import { LiveQuotesService } from './live-quotes.service';
import { quoteAddresses, type QuoteAddressIds } from './quote-address';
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

test('GHN uses active canonical names and any optional street only for districtless ends', async () => {
  const read: CarrierAddressReader = async (_tx, q) =>
    buildResolution(q, version, [
      { level: 'PROVINCE', canonicalCode: '79', carrierIdentifier: '1000001' },
      { level: 'WARD', canonicalCode: '26734', carrierIdentifier: '1003646' },
      ...both.filter((e) => !['79', '26734', '00001'].includes(e.canonicalCode)),
      { level: 'WARD', canonicalCode: '00001', carrierIdentifier: '1003430' },
    ]);
  const reads: unknown[] = [];
  let wardParent = '79';
  const tx = {
    addressReferenceVersion: {
      findFirst: async (query: unknown) => (reads.push(query), { id: 'active-v5' }),
    },
    addressReferenceUnit: {
      findMany: async (query: unknown) => {
        reads.push(query);
        return [
          { code: '79', level: 'PROVINCE', name: 'Hồ Chí Minh', parent_code: null },
          {
            code: '26734',
            level: 'WARD',
            name: 'Sài Gòn',
            unit_type: 'Phường',
            parent_code: wardParent,
          },
          { code: '01', level: 'PROVINCE', name: 'Hà Nội', parent_code: null },
          { code: '00001', level: 'WARD', name: 'Ba Đình', unit_type: 'Phường', parent_code: '01' },
        ];
      },
    },
  };
  const input = {
    origin: {
      province_code: '79',
      district_code: null,
      ward_code: '26734',
      street_line: ' 72 Đường Mẫu ',
    },
    destination: { province_code: '01', district_code: null, ward_code: '00001' },
    parcel: { weight_gram: 800, declared_value_vnd: 450000 },
    cod_amount_vnd: 450000,
  };
  const accounts = (['GHN', 'GHTK'] as const).map((carrier_code) => ({
    id: randomUUID(),
    merchant_id: randomUUID(),
    carrier_code,
    environment: 'sandbox',
  }));
  const results = await quoteAddresses(
    read,
    tx as never,
    accounts,
    liveQuoteInput(input),
    new Date()
  );
  const ghn = results.get('GHN');
  assert.ok(ghn && 'ids' in ghn);
  assert.equal(ghn.ids.origin.ward, '1003646');
  assert.deepEqual(ghn.ids.ghnAddressV2, {
    origin: '72 Đường Mẫu, Phường Sài Gòn, Hồ Chí Minh',
    destination: 'Phường Ba Đình, Hà Nội',
  });
  const other = results.get('GHTK');
  assert.ok(other && 'ids' in other);
  assert.equal(other.ids.ghnAddressV2, undefined);
  assert.deepEqual(reads, [
    { where: { status: 'ACTIVE' }, select: { id: true } },
    {
      where: { version_id: 'active-v5', code: { in: ['79', '26734', '01', '00001'] } },
      select: { code: true, level: true, name: true, unit_type: true, parent_code: true },
    },
  ]);
  wardParent = '01';
  const refused = await quoteAddresses(
    read,
    tx as never,
    accounts,
    liveQuoteInput(input),
    new Date()
  );
  assert.deepEqual(refused.get('GHN'), {
    refusal: { availability: 'UNKNOWN_ERROR', reason_code: 'ADDRESS_MAPPING_UNAVAILABLE' },
  });
  assert.ok('ids' in refused.get('GHTK')!);
});
