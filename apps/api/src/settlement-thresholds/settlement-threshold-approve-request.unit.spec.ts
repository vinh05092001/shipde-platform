import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { openingCarryInput } from './settlement-opening-carry.service';
import { registerSettlementThresholdBodyParser } from './settlement-threshold-body-parser';
import { rewriteSettlementThresholdPath } from './settlement-threshold-path-guard';
import { SettlementThresholdsController } from './settlement-thresholds.controller';

/** FEAT-SET-02 A2 (D13): the approve and effective routes' path, body and answer order. */
const ID = '0b6f3f0e-6a3c-4c7e-9a52-2f1d7b0c1a11';
const APPROVE = `/api/v1/policies/settlement-thresholds/${ID}/approve`;
const EFFECTIVE = '/api/v1/policies/settlement-thresholds/effective';

type FakeReq = EventEmitter & { body?: unknown; actorContext?: object };

/** Runs the route-scoped reader; `text` null sends no body at all. */
function readBody(method: string, path: string, text: string | null, actorContext?: object) {
  const headers: Record<string, string> =
    text === null
      ? {}
      : { 'content-type': 'application/json', 'content-length': String(text.length) };
  const req = Object.assign(new EventEmitter(), {
    method,
    path,
    headers,
    resume: () => undefined,
    actorContext,
  }) as FakeReq;
  let passed = 0;
  registerSettlementThresholdBodyParser({
    use: (mw: (q: FakeReq, s: object, n: () => void) => void) => mw(req, {}, () => (passed += 1)),
  });
  if (text !== null) {
    req.emit('data', Buffer.from(text, 'utf8'));
    req.emit('end');
  }
  return { req, passed };
}

async function outcome(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return { status: err.getStatus(), field: err.fields?.[0]?.field };
  }
  return { status: 200, field: undefined };
}

function controller() {
  const calls: string[] = [];
  const approval = {
    approve: async (_a: unknown, id: string) => (calls.push(id), { id }),
    effective: async () => null,
  };
  const res = { status: () => res, setHeader: () => res, end: () => res };
  return {
    c: new SettlementThresholdsController({} as never, approval as never, {} as never),
    calls,
    res,
  };
}

const shop = { userId: 'u', merchantId: 'm' };

test('A3 only referenced new-account evidence permits omitted or explicit zero VND', () => {
  const base = {
    carrier_account_id: ID,
    first_cutoff: '2026-12-01T10:00:00Z',
    source_reference: '  Carrier evidence fixture  ',
  };
  const confirmation = { ...base, source_kind: 'CARRIER_NEW_ACCOUNT_CONFIRMATION' };
  const prior = openingCarryInput({ ...base, opening_carry_vnd: 0 });
  assert.equal(prior.source_kind, 'PRIOR_CARRIER_CLOSE');
  assert.equal(prior.opening_carry_vnd, 0n);
  const zero = openingCarryInput(confirmation);
  assert.equal(zero.opening_carry_vnd, 0n);
  assert.equal(zero.source_reference, base.source_reference.trim());
  assert.deepEqual(openingCarryInput({ ...confirmation, opening_carry_vnd: 0 }), zero);
  for (const [value, field] of [
    [base, 'opening_carry_vnd'],
    [{ ...base, source_kind: 'PRIOR_CARRIER_CLOSE' }, 'opening_carry_vnd'],
    [{ ...base, source_kind: null }, 'source_kind'],
    [{ ...confirmation, opening_carry_vnd: NaN }, 'opening_carry_vnd'],
    [{ ...confirmation, opening_carry_vnd: 1 }, 'opening_carry_vnd'],
    [{ ...confirmation, opening_carry_vnd: null }, 'opening_carry_vnd'],
    [{ ...confirmation, source_reference: '' }, 'source_reference'],
  ] as const) {
    assert.throws(
      () => openingCarryInput(value),
      (error) => error instanceof CanonicalApiException && error.fields?.[0]?.field === field
    );
  }
});

test('AC-SET-02-12 an undecodable approve id becomes a fixed unknown id; others pass unchanged', () => {
  assert.equal(
    rewriteSettlementThresholdPath('/api/v1/policies/settlement-thresholds/%FF/approve?x=1'),
    '/api/v1/policies/settlement-thresholds/invalid/approve?x=1'
  );
  assert.equal(
    rewriteSettlementThresholdPath('/API/V1/policies/settlement-thresholds/%E0%A4%A/Approve/'),
    '/API/V1/policies/settlement-thresholds/invalid/Approve/'
  );
  for (const url of [
    APPROVE,
    `${APPROVE}?a=%FF`,
    EFFECTIVE,
    '/api/v1/policies/settlement/%FF/approve',
  ]) {
    assert.equal(rewriteSettlementThresholdPath(url), url);
  }
});

test('AC-SET-02-12 approve takes no body or {}; another body is 400 after the shop check', async () => {
  const { c, calls, res } = controller();
  const none = readBody('POST', APPROVE, null, shop);
  assert.equal(none.passed, 1);
  assert.equal(none.req.body, undefined);
  assert.equal((await outcome(() => c.approve(none.req as never, res as never, ID))).status, 200);
  const empty = readBody('POST', APPROVE, '{}', shop);
  assert.equal((await outcome(() => c.approve(empty.req as never, res as never, ID))).status, 200);
  const extra = readBody('POST', APPROVE, '{"status":"APPROVED"}', shop);
  assert.deepEqual(await outcome(() => c.approve(extra.req as never, res as never, ID)), {
    status: 400,
    field: 'body',
  });
  const malformed = readBody('POST', APPROVE, '{"a":', { userId: 'u', merchantId: null });
  assert.equal(malformed.passed, 1, 'the reader leaves the answer to the guards');
  assert.equal(
    (await outcome(() => c.approve(malformed.req as never, res as never, ID))).status,
    403
  );
  assert.deepEqual(calls, [ID, ID]);
});

test('AC-SET-02-11 a body on the effective read is 400 after the shop check', async () => {
  const { c, res } = controller();
  const q = { carrier_account_id: ID, on: '2026-12-15' };
  const clean = readBody('GET', EFFECTIVE, null, shop);
  assert.equal((await outcome(() => c.effective(clean.req as never, res as never, q))).status, 200);
  const withBody = readBody('GET', EFFECTIVE, '{}', shop);
  assert.equal(
    (await outcome(() => c.effective(withBody.req as never, res as never, q))).status,
    400
  );
  const shopless = readBody('GET', EFFECTIVE, '{}', { userId: 'u', merchantId: null });
  assert.equal(
    (await outcome(() => c.effective(shopless.req as never, res as never, q))).status,
    403
  );
});
