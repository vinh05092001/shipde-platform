import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type ArgumentsHost, HttpException } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { policyInput } from './settlement-policy-input';
import { SettlementPoliciesExceptionFilter } from './settlement-policies.filter';

const valid = {
  carrier_account_id: '0b6f3f0e-6a3c-4c7e-9a52-2f1d7b0c1a11',
  eligibility_days_after_delivery: 1,
  batch_weekdays: [5, 2],
  batch_cutoff_time: '17:00',
  transfer_lag_business_days: 2,
  holidays: ['2027-02-08', '2027-01-01'],
  source_reference: 'Hop dong GHN 2026, phu luc COD',
  effective_from: '2026-12-01',
};

function fieldOf(body: unknown): string | undefined {
  try {
    policyInput(body);
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    assert.equal(err.code, 'VALIDATION_ERROR');
    assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET-MARKER/);
    return err.fields?.[0]?.field;
  }
  return undefined;
}

test('AC-SET-01-02 rejects each invalid create body by field name without echoing values', () => {
  const cases: [Record<string, unknown>, string][] = [
    // An unknown key is reported as `body`: a key can itself carry PII.
    [{ ...valid, merchant_id: 'SECRET-MARKER' }, 'body'],
    [{ ...valid, 'customer@example.com': true }, 'body'],
    [{ ...valid, carrier_account_id: 'SECRET-MARKER' }, 'carrier_account_id'],
    [{ ...valid, eligibility_days_after_delivery: -1 }, 'eligibility_days_after_delivery'],
    [{ ...valid, eligibility_days_after_delivery: 1.5 }, 'eligibility_days_after_delivery'],
    [{ ...valid, batch_weekdays: [] }, 'batch_weekdays'],
    [{ ...valid, batch_weekdays: [0] }, 'batch_weekdays'],
    [{ ...valid, batch_weekdays: [2, 2] }, 'batch_weekdays'],
    [{ ...valid, batch_cutoff_time: '24:00' }, 'batch_cutoff_time'],
    [{ ...valid, transfer_lag_business_days: 31 }, 'transfer_lag_business_days'],
    [{ ...valid, holidays: ['2027-01-01', '2027-01-01'] }, 'holidays'],
    [{ ...valid, holidays: ['SECRET-MARKER'] }, 'holidays'],
    [{ ...valid, source_reference: '   ' }, 'source_reference'],
    [{ ...valid, effective_from: '2026-02-30' }, 'effective_from'],
    [{ ...valid, effective_to: '2026-11-30' }, 'effective_to'],
  ];
  for (const [body, field] of cases) assert.equal(fieldOf(body), field, field);
  assert.equal(fieldOf([]), 'body');
  const parsed = policyInput({ ...valid, source_reference: '  Phu luc COD ', effective_to: null });
  assert.equal(parsed.source_reference, 'Phu luc COD');
  assert.deepEqual(parsed.batch_weekdays, [2, 5]);
  assert.deepEqual(
    parsed.holidays.map((d) => d.toISOString().slice(0, 10)),
    ['2027-01-01', '2027-02-08']
  );
  assert.equal(parsed.effective_to, null);
  const { holidays: _omitted, ...withoutHolidays } = valid;
  assert.deepEqual(policyInput(withoutHolidays).holidays, []);
});

function run(exception: unknown, onEnd: () => void = () => undefined) {
  const sent: { status?: number; body?: Record<string, unknown> } = {};
  const res = {
    setHeader: () => res,
    status(code: number) {
      sent.status = code;
      return res;
    },
    end(text: string) {
      onEnd();
      sent.body = JSON.parse(text) as Record<string, unknown>;
      return res;
    },
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId: 'corr-unit-1' }),
      getResponse: () => res,
    }),
  } as unknown as ArgumentsHost;
  new SettlementPoliciesExceptionFilter().catch(exception, host);
  return sent;
}

test('AC-SET-01-06 every error carries the canonical envelope; non-HTTP errors give no detail', () => {
  const canonical = run(new CanonicalApiException(404, 'NOT_FOUND', 'x'));
  assert.equal(canonical.status, 404);
  assert.deepEqual(canonical.body?.meta, { correlation_id: 'corr-unit-1' });
  assert.equal((canonical.body?.error as { code: string }).code, 'NOT_FOUND');

  const crash = run(new Error('relation "settlement_policy_versions" SECRET-MARKER'));
  assert.equal(crash.status, 500);
  assert.equal((crash.body?.error as { code: string }).code, 'INTERNAL_ERROR');
  assert.deepEqual(crash.body?.meta, { correlation_id: 'corr-unit-1' });
  assert.doesNotMatch(JSON.stringify(crash.body), /SECRET-MARKER|settlement_policy_versions|stack/);
});

test('D12 every 5xx logs one structured line before the response is sent', (t) => {
  const order: string[] = [];
  const lines: string[] = [];
  t.mock.method(console, 'error', (line: string) => {
    order.push('log');
    lines.push(line);
  });
  const cases: [unknown, number][] = [
    // The deadlock-exhausted review answer: canonical, passed through as is.
    [new CanonicalApiException(503, 'SERVICE_UNAVAILABLE', 'busy', true), 503],
    [new CanonicalApiException(500, 'INTERNAL_ERROR', 'x'), 500],
    [new HttpException('upstream', 502), 503],
    [new Error('crash'), 500],
  ];
  for (const [exception, status] of cases) {
    order.length = 0;
    lines.length = 0;
    const sent = run(exception, () => order.push('send'));
    assert.equal(sent.status, status);
    assert.deepEqual(order, ['log', 'send']);
    assert.match(lines[0], /settlement policy request failed/);
  }
  // 4xx answers, canonical or not, stay out of the error log.
  for (const exception of [
    new CanonicalApiException(404, 'NOT_FOUND', 'x'),
    new CanonicalApiException(409, 'CONFLICT', 'x'),
    new HttpException('bad', 400),
  ]) {
    order.length = 0;
    run(exception, () => order.push('send'));
    assert.deepEqual(order, ['send']);
  }
});
