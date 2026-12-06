import 'reflect-metadata';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { registerSettlementThresholdBodyParser } from './settlement-threshold-body-parser';
import { thresholdInput } from './settlement-threshold-input';
import { SettlementThresholdsController } from './settlement-thresholds.controller';
import { SettlementThresholdsService } from './settlement-thresholds.service';

/** FEAT-SET-02 A1: request ordering (D5), lock conflicts (D5) and contract parity (D3). */
const valid = {
  carrier_account_id: '0b6f3f0e-6a3c-4c7e-9a52-2f1d7b0c1a11',
  minimum_remittance_vnd: 500000,
  source_reference: 'Hop dong GHN 2026, phu luc COD',
  effective_from: '2026-12-01',
};

const accepts = (source: string) => {
  try {
    thresholdInput({ ...valid, source_reference: source });
    return true;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return false;
  }
};

type FakeReq = EventEmitter & { actorContext?: object };

/** Runs the route-scoped reader on one request and reports whether it answered by itself. */
function readBody(method: string, text: string, actorContext?: object) {
  const req = Object.assign(new EventEmitter(), {
    method,
    path: '/api/v1/policies/settlement-thresholds',
    headers: { 'content-type': 'application/json', 'content-length': String(text.length) },
    resume: () => undefined,
    actorContext,
  }) as FakeReq;
  let answered = false;
  let passed = 0;
  const res = { writeHead: () => (answered = true), end: () => (answered = true) };
  registerSettlementThresholdBodyParser({
    use: (mw: (q: FakeReq, s: typeof res, n: () => void) => void) =>
      mw(req, res, () => (passed += 1)),
  });
  req.emit('data', Buffer.from(text, 'utf8'));
  req.emit('end');
  return { req, answered, passed };
}

async function statusOf(run: () => Promise<unknown>) {
  try {
    await run();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    return { status: err.getStatus(), field: err.fields?.[0]?.field };
  }
  return { status: 0, field: undefined };
}

test('AC-SET-02-02 a shopless session is 403 before its body is judged; a repeated key is named', async () => {
  const service = { create: async () => assert.fail('no write'), list: async () => [] };
  const controller = new SettlementThresholdsController(service as never, {} as never, {} as never);
  const res = {} as never;
  const shopless = readBody('POST', '{"a":', { userId: 'u', merchantId: null });
  assert.equal(shopless.answered, false, 'the reader leaves the answer to the guards');
  assert.equal(shopless.passed, 1);
  assert.equal(
    (await statusOf(() => controller.create(shopless.req as never, res, undefined))).status,
    403
  );
  const actor = { userId: 'u', merchantId: 'm' };
  const malformed = readBody('POST', '{"a":', actor);
  assert.deepEqual(
    await statusOf(() => controller.create(malformed.req as never, res, undefined)),
    {
      status: 400,
      field: 'body',
    }
  );
  const repeated = readBody(
    'POST',
    '{"minimum_remittance_vnd":1,"minimum_remittance_vnd":2}',
    actor
  );
  assert.deepEqual(await statusOf(() => controller.create(repeated.req as never, res, undefined)), {
    status: 400,
    field: 'minimum_remittance_vnd',
  });
  const listBody = readBody('GET', '{}', { userId: 'u', merchantId: null });
  assert.equal(listBody.answered, false);
  assert.equal((await statusOf(() => controller.list(listBody.req as never, res, {}))).status, 403);
});

test('AC-SET-02-07 a lock conflict surfaced as a raw-query error is a retryable 503', async () => {
  const conflict = new Prisma.PrismaClientKnownRequestError('Raw query failed. Code: `40001`.', {
    code: 'P2010',
    clientVersion: Prisma.prismaVersion.client,
    meta: { code: '40001', message: 'could not serialize access due to concurrent update' },
  });
  const db = { $transaction: async () => Promise.reject(conflict) };
  const service = new SettlementThresholdsService(db as never, {} as never);
  const actor = { userId: 'u', merchantId: 'm' } as never;
  let thrown: unknown;
  try {
    await service.create(actor, {} as never, 'c');
  } catch (err) {
    thrown = err;
  }
  assert.ok(thrown instanceof CanonicalApiException);
  assert.equal(thrown.getStatus(), 503);
  assert.equal(thrown.retryable, true);
});

test('AC-SET-02-02 the contract pattern for source_reference rejects what the runtime rejects', () => {
  const yaml = readFileSync(
    resolve(__dirname, '../../../../docs/product-spec/contracts/openapi.yaml'),
    'utf8'
  );
  const section = yaml.slice(yaml.indexOf('    SettlementThresholdInput:'));
  const pattern = /source_reference:[\s\S]*?pattern: '([^']+)'/.exec(section)?.[1];
  assert.ok(pattern);
  const contract = new RegExp(pattern, 'u');
  for (const source of ['A\u0001B', 'A\u0085B', ' \u0001 ', '   ', '', 'ok', ' Phu luc COD ']) {
    assert.equal(contract.test(source), accepts(source), JSON.stringify(source));
  }
});
