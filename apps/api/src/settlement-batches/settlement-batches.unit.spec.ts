import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { parsePeriodBody, rewritePeriodPath } from '../settlement-periods/period-body-parser';
import { PeriodErrorFilter } from '../settlement-periods/period-error.filter';
import {
  BatchAmountRangeError,
  bankMatchInput,
  bankStatusFor,
  batchInput,
  carrierTransferInput,
  pathId,
  toVnd,
} from './batch-input';

const valid = { external_batch_ref: 'GHN-2026-11/07', carrier_reported_amount_vnd: 1_250_000 };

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

test('AC-BAT-02-01 the bank status depends only on the bank total and the control amount', () => {
  assert.equal(bankStatusFor(1000, null), 'NO_DATA');
  assert.equal(bankStatusFor(1000, 0), 'UNMATCHED');
  assert.equal(bankStatusFor(1000, 1000), 'MATCHED_FULL');
  assert.equal(bankStatusFor(1000, 999), 'RECEIVED_SHORT');
  assert.equal(bankStatusFor(1000, 1001), 'RECEIVED_OVER');
  assert.equal(bankStatusFor(0, 0), 'UNMATCHED');
  assert.equal(bankStatusFor(0, 5), 'RECEIVED_OVER');
  // The function has no carrier transfer input at all: the carrier status can never change it.
  assert.equal(bankStatusFor.length, 2);
});

test('AC-BAT-02-04 rejects each invalid batch, transfer and bank body by field name', () => {
  const cases: [() => unknown, string][] = [
    [() => batchInput({ ...valid, merchant_id: 'SECRET-MARKER' }), 'merchant_id'],
    [() => batchInput({ ...valid, bank_status: 'MATCHED_FULL' }), 'bank_status'],
    [() => batchInput({ ...valid, external_batch_ref: ' SECRET-MARKER' }), 'external_batch_ref'],
    [() => batchInput({ ...valid, external_batch_ref: 'A'.repeat(65) }), 'external_batch_ref'],
    [
      () => batchInput({ ...valid, carrier_reported_amount_vnd: -1 }),
      'carrier_reported_amount_vnd',
    ],
    [
      () => batchInput({ ...valid, carrier_reported_amount_vnd: 1.5 }),
      'carrier_reported_amount_vnd',
    ],
    [
      () => batchInput({ ...valid, carrier_reported_amount_vnd: '100' }),
      'carrier_reported_amount_vnd',
    ],
    [
      () => batchInput({ ...valid, carrier_reported_amount_vnd: 2 ** 53 }),
      'carrier_reported_amount_vnd',
    ],
    [() => batchInput([]), 'body'],
    [() => carrierTransferInput({ reported_on: '2026-02-30' }), 'reported_on'],
    [() => carrierTransferInput({ reported_on: '2026-11-07', bank_status: 'X' }), 'bank_status'],
    [() => bankMatchInput({ received_amount_vnd: -5 }), 'received_amount_vnd'],
    [
      () => bankMatchInput({ received_amount_vnd: 10, carrier_transfer_status: 'X' }),
      'carrier_transfer_status',
    ],
    [() => bankMatchInput(undefined), 'body'],
  ];
  for (const [run, field] of cases) assert.equal(fieldOf(run), field, field);
  assert.deepEqual(batchInput(valid), { ...valid, carrier_reported_waybill_count: null });
  assert.equal(
    carrierTransferInput({ reported_on: '2026-11-07' }).reported_on.toISOString(),
    '2026-11-07T00:00:00.000Z'
  );
  const observation = { received_amount_vnd: 0, expected_version: 0, reason: 'Chứng từ' };
  assert.deepEqual(bankMatchInput({ ...observation, reason: ' Chứng từ ' }), observation);
  assert.equal(
    fieldOf(() => bankMatchInput({ received_amount_vnd: 0 })),
    'expected_version'
  );
  for (const invalidVersion of [-1, 2.5, 2_147_483_648, '0']) {
    assert.equal(
      fieldOf(() => bankMatchInput({ ...observation, expected_version: invalidVersion })),
      'expected_version'
    );
  }
  for (const invalidReason of [undefined, '', '   ', 'a'.repeat(501), 'a\nb']) {
    assert.equal(
      fieldOf(() => bankMatchInput({ ...observation, reason: invalidReason })),
      'reason'
    );
  }
});

test('AC-BAT-02-04 the body reader rejects rounded number literals; bad path ids become 404', () => {
  assert.equal(parsePeriodBody(Buffer.from('{"received_amount_vnd":1e3}')), 'non_integer_number');
  assert.equal(parsePeriodBody(Buffer.from('{"received_amount_vnd":5.0}')), 'non_integer_number');
  assert.deepEqual(parsePeriodBody(Buffer.from('{"received_amount_vnd":5}')), {
    body: { received_amount_vnd: 5 },
  });
  assert.equal(
    rewritePeriodPath('/%FF/settlement-batches?page=1'),
    '/invalid/settlement-batches?page=1'
  );
  assert.equal(rewritePeriodPath('/abc/settlement-batches'), '/abc/settlement-batches');
  for (const bad of ['invalid', 'SECRET-MARKER', undefined]) {
    try {
      pathId(bad);
      assert.fail('expected 404');
    } catch (err) {
      assert.ok(err instanceof CanonicalApiException);
      assert.equal(err.getStatus(), 404);
      assert.equal(err.code, 'NOT_FOUND');
    }
  }
});

function run(exception: unknown) {
  const sent: { status?: number; body?: Record<string, unknown> } = {};
  const res = {
    headersSent: false,
    statusCode: 0,
    setHeader() {},
    end(text: string) {
      sent.status = res.statusCode;
      sent.body = JSON.parse(text);
    },
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId: 'corr-unit-2', headers: {} }),
      getResponse: () => res,
    }),
  } as unknown as ArgumentsHost;
  const original = console.error;
  const logged: string[] = [];
  console.error = (line: string) => logged.push(line);
  try {
    new PeriodErrorFilter().catch(exception, host);
  } finally {
    console.error = original;
  }
  return { ...sent, logged };
}

test('AC-BAT-02-06 a stored amount outside the exact VND range fails closed with a 500', () => {
  assert.equal(toVnd(9007199254740991n), Number.MAX_SAFE_INTEGER);
  assert.throws(() => toVnd(9007199254740992n), BatchAmountRangeError);
  assert.throws(() => toVnd(-1n), BatchAmountRangeError);
  const failed = run(new BatchAmountRangeError());
  assert.equal(failed.status, 500);
  assert.deepEqual(failed.body?.error, {
    code: 'INTERNAL_ERROR',
    message: 'Số tiền của lô vượt phạm vi cho phép',
    retryable: false,
  });
  assert.equal(failed.logged.length, 1);
  assert.doesNotMatch(failed.logged[0], /corr-unit-2/);
  // Any other failure stays the retryable 503.
  assert.equal(run(new Error('boom')).status, 503);
});
