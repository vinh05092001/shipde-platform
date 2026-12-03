import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { contentLength, parsePeriodBody } from './period-body-parser';
import { PeriodErrorFilter } from './period-error.filter';
import { listInput, periodInput } from './period-input';

const account = '0b9f6a52-3c1e-4d7a-9f00-6d1c2a3b4c5d';
const valid = { carrier_account_id: account, period_start: '2026-11-01', period_end: '2026-11-30' };

function fieldOf(run: () => unknown): string | undefined {
  try {
    run();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    assert.equal(err.code, 'VALIDATION_ERROR');
    assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET-MARKER/);
    return err.fields?.[0]?.field;
  }
  return undefined;
}

test('AC-BAT-01-02 rejects each invalid period body by field name without echoing values', () => {
  const cases: [unknown, string][] = [
    [{ ...valid, merchant_id: 'SECRET-MARKER' }, 'merchant_id'],
    [{ ...valid, '': 1 }, ''],
    [{ ...valid, carrier_account_id: 'SECRET-MARKER' }, 'carrier_account_id'],
    [{ ...valid, carrier_account_id: 42 }, 'carrier_account_id'],
    [{ ...valid, period_start: '2026-02-30' }, 'period_start'],
    [{ ...valid, period_start: '2026-11-01T00:00:00Z' }, 'period_start'],
    [{ ...valid, period_end: '2026-10-31' }, 'period_end'],
    [{ ...valid, period_start: '2025-11-29', period_end: '2026-11-30' }, 'period_end'],
    [[], 'body'],
    [undefined, 'body'],
  ];
  for (const [body, field] of cases)
    assert.equal(
      fieldOf(() => periodInput(body)),
      field,
      field
    );
  const leap = periodInput({ ...valid, period_start: '2024-01-01', period_end: '2024-12-31' });
  assert.equal(leap.period_end.toISOString(), '2024-12-31T00:00:00.000Z');
  const one = periodInput({
    ...valid,
    carrier_account_id: account.toUpperCase(),
    period_end: '2026-11-01',
  });
  assert.equal(one.carrier_account_id, account);
});

test('AC-BAT-01-05 list query: optional account filter and bounded paging', () => {
  assert.deepEqual(listInput({}), { carrier_account_id: undefined, page: 1, page_size: 50 });
  assert.equal(listInput({ page: '2', page_size: '200' }).page_size, 200);
  assert.equal(
    fieldOf(() => listInput({ page_size: '201' })),
    'page_size'
  );
  assert.equal(
    fieldOf(() => listInput({ page: '0' })),
    'page'
  );
  assert.equal(
    fieldOf(() => listInput({ page: ['1', '2'] })),
    'page'
  );
  assert.equal(
    fieldOf(() => listInput({ carrier_account_id: 'x' })),
    'carrier_account_id'
  );
});

test('AC-BAT-01-02 the body reader rejects duplicate keys, bad UTF-8 and non-decimal lengths', () => {
  assert.deepEqual(parsePeriodBody(Buffer.from(JSON.stringify(valid))), { body: valid });
  const dup = `{"carrier_account_id":"${account}","period_start":"2026-11-01","period_end":"2026-11-30","period_end":"2027-11-30"}`;
  assert.equal(parsePeriodBody(Buffer.from(dup)), 'duplicate_key');
  assert.equal(parsePeriodBody(Buffer.from('{"a":1,"\\u0061":2}')), 'duplicate_key');
  assert.equal(parsePeriodBody(Buffer.from([0x7b, 0xff, 0x7d])), 'invalid_json');
  assert.equal(parsePeriodBody(Buffer.from('{')), 'invalid_json');
  assert.equal(contentLength('00'), 0);
  assert.equal(contentLength('120'), 120);
  assert.ok(Number.isNaN(contentLength('0x10')));
  assert.equal(contentLength(undefined), null);
});

function run(exception: unknown) {
  const sent: { status?: number; body?: Record<string, unknown>; headers: Record<string, string> } =
    { headers: {} };
  const res = {
    headersSent: false,
    statusCode: 0,
    setHeader(name: string, value: string) {
      sent.headers[name.toLowerCase()] = value;
    },
    end(text: string) {
      sent.status = res.statusCode;
      sent.body = JSON.parse(text);
    },
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId: 'corr-unit-1', headers: {} }),
      getResponse: () => res,
    }),
  } as unknown as ArgumentsHost;
  const logged: string[] = [];
  const original = console.error;
  console.error = (line: string) => logged.push(line);
  try {
    new PeriodErrorFilter().catch(exception, host);
  } finally {
    console.error = original;
  }
  return { ...sent, logged };
}

test('AC-BAT-01-06 every error is canonical; unexpected failures give 503 without detail', () => {
  const overlap = run(new CanonicalApiException(409, 'PERIOD_OVERLAP', 'x', false));
  assert.equal(overlap.status, 409);
  assert.deepEqual(overlap.body?.meta, { correlation_id: 'corr-unit-1' });
  assert.equal(overlap.headers['cache-control'], 'private, no-store');

  const session = run(new CanonicalApiException(401, 'SESSION_INVALID', 'x', false));
  assert.equal((session.body?.error as { next_action?: string }).next_action, 'LOGIN');

  const crash = run(new Error('relation "audit_periods" SECRET-MARKER'));
  assert.equal(crash.status, 503);
  assert.equal((crash.body?.error as { code: string }).code, 'SERVICE_UNAVAILABLE');
  assert.doesNotMatch(JSON.stringify(crash.body), /SECRET-MARKER|audit_periods/);
  assert.equal(crash.logged.length, 1);
  assert.doesNotMatch(crash.logged[0], /SECRET-MARKER|corr-unit-1/);
  assert.match(crash.logged[0], /withheld:/);
});
