import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { ownsObject } from './rate-contract-file';
import { RateContractsExceptionFilter } from './rate-contracts-exception.filter';

function host(correlationId?: string) {
  const sent: { status?: number; body?: Record<string, unknown>; headers: Record<string, string> } =
    {
      headers: {},
    };
  const res = {
    setHeader: (k: string, v: string) => (sent.headers[k] = v),
    status(code: number) {
      sent.status = code;
      return this;
    },
    json: (body: Record<string, unknown>) => (sent.body = body),
  };
  const h = {
    switchToHttp: () => ({ getRequest: () => ({ correlationId }), getResponse: () => res }),
  } as unknown as ArgumentsHost;
  return { h, sent };
}

test('AC-RATE-01-07 a non-HTTP error becomes a canonical 500 with correlation and no detail', () => {
  const { h, sent } = host('corr-rate-7');
  const secret = 'merchants/abc/rate-contracts/key.pdf password=hunter2';
  new RateContractsExceptionFilter().catch(new Error(secret), h);
  assert.equal(sent.status, 500);
  assert.deepEqual(sent.body?.meta, { correlation_id: 'corr-rate-7' });
  assert.equal((sent.body?.error as { code: string }).code, 'INTERNAL_ERROR');
  assert.equal(JSON.stringify(sent.body).includes('hunter2'), false);

  const fresh = host();
  new RateContractsExceptionFilter().catch('thrown string', fresh.h);
  const id = (fresh.sent.body?.meta as { correlation_id: string }).correlation_id;
  assert.ok(id && fresh.sent.headers['x-correlation-id'] === id);
});

test('AC-RATE-01-08 stored objects are trusted only inside the tenant prefix and current bucket', () => {
  const m = '11111111-1111-4111-8111-111111111111';
  const ok = `merchants/${m}/rate-contracts/d/abc.pdf`;
  assert.equal(ownsObject(m, 'b', ok, 'b'), true);
  assert.equal(ownsObject(m, 'other', ok, 'b'), false);
  assert.equal(ownsObject(m, 'b', 'merchants/2222/rate-contracts/d/abc.pdf', 'b'), false);
  assert.equal(ownsObject(m, 'b', `merchants/${m}/rate-contracts/../../x.pdf`, 'b'), false);
  assert.equal(ownsObject(m, 'b', `merchants/${m}/attachments/x.png`, 'b'), false);
});
