import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyBodyParsers } from '../body-parsers';
import type { FeeRead } from '../expected-fees/expected-fee-inputs';
import { expectedFeeView } from '../expected-fees/expected-fee-view';
import { registerAuditRunBodyGuard } from './audit-run-body-guard';
import { runOf, snapshotOf } from './audit-run-snapshot';

const USER = '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b';
const SHIPMENT = '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c';
const WH_A = '0d0d0d0d-0d0d-4d0d-8d0d-0d0d0d0d0d0d';
const CARD = '0f0f0f0f-0f0f-4f0f-8f0f-0f0f0f0f0f0f';
const NOW = new Date('2026-12-03T10:00:00Z');
const tier = (from: number, to: number, base: bigint) => ({
  weight_from_g: from,
  weight_to_g: to,
  base_fee: base,
  step_fee: 0n,
  step_weight_g: 0,
});
const CARD_ROW = {
  id: CARD,
  version: 1,
  effective_from: new Date('2026-11-01T00:00:00Z'),
  effective_to: null,
  volumetric_divisor: 5000,
};

test('D6 the snapshot keeps exactly what the calculation reads of the dimensions', () => {
  const base = {
    shipment: {
      id: SHIPMENT,
      order_id: USER,
      carrier_code: 'GHN',
      carrier_account_id: CARD,
      tracking_code: 'T',
      branch_id: null,
      warehouse_id: WH_A,
      declared_weight_g: 100,
      charged_weight_g: null,
      created_at: NOW,
    },
    cards: [CARD_ROW],
    route: 'INTRA_PROVINCE',
    tiers: [tier(0, 100_000, 1n), { ...tier(100_000, 200_000, -5n) }],
    origin: { warehouse_id: WH_A, province: 'Hà Nội' },
    destination: { order_id: USER, province: 'Hà Nội' },
    rate_date: '2026-12-03',
  } as const;
  for (const dimensions of [
    null,
    { length: 30, width: 20, height: 20 },
    { length: 30, width: 20 },
    { length: '30', width: 20, height: 20 },
    { length: 1.5, width: 1, height: 1 },
    [30, 20, 20],
    'x',
  ]) {
    const read = { ...base, shipment: { ...base.shipment, dimensions } } as unknown as FeeRead;
    assert.deepEqual(runOf(read).result, expectedFeeView(read), JSON.stringify(dimensions));
    assert.equal(runOf(read).input_snapshot_hash, runOf(read).input_snapshot_hash);
  }
  // Snapshot money is a signed safe integer; beyond it the run fails closed.
  const huge = { ...base, tiers: [tier(0, 1, BigInt(Number.MAX_SAFE_INTEGER) + 1n)] };
  assert.throws(() =>
    snapshotOf({ ...huge, shipment: { ...base.shipment, dimensions: null } } as never)
  );
});

type Middleware = (req: unknown, res: unknown, next: () => void) => void;

test('D9 undecodable run ids are rewritten and a body on either route is refused', () => {
  const chain: unknown[][] = [];
  const app = {
    use: (...a: unknown[]) => void chain.push(a),
    useBodyParser: () => undefined,
    set: () => undefined,
  };
  applyBodyParsers(app as never, 1024);
  const first = chain[0][0] as Middleware;
  for (const [url, want] of [
    ['/api/v1/shipments/%FF/audit-runs', '/api/v1/shipments/invalid/audit-runs'],
    ['/api/v1/audit-runs/%FF?x=1', '/api/v1/audit-runs/invalid?x=1'],
  ]) {
    const req = { url };
    first(req, {}, () => undefined);
    assert.equal(req.url, want);
  }
  const run = (method: string, url: string, headers: Record<string, string>) => {
    let code = 0;
    registerAuditRunBodyGuard({
      use: (fn: Middleware) =>
        fn(
          { method, url, headers, resume: () => undefined },
          { writeHead: (s: number) => void (code = s), end: () => undefined },
          () => undefined
        ),
    });
    return code;
  };
  const post = `/api/v1/shipments/${SHIPMENT}/audit-runs`;
  assert.equal(run('POST', post, {}), 0);
  assert.equal(run('POST', post, { 'content-length': '00' }), 0);
  assert.equal(run('POST', post, { 'content-length': '2' }), 400);
  assert.equal(run('POST', `${post}/`, { 'transfer-encoding': 'chunked' }), 400);
  assert.equal(run('GET', `/api/v1/audit-runs/${SHIPMENT}`, { 'content-length': '2' }), 400);
});
