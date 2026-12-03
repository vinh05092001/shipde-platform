import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { evaluateAccountRemittance } from './account-remittance';
import { parseThresholdBody } from './settlement-threshold-body-parser';
import { listInput, thresholdInput } from './settlement-threshold-input';
import { SettlementThresholdsExceptionFilter } from './settlement-thresholds.filter';
import { vnd } from './settlement-thresholds.service';

const valid = {
  carrier_account_id: '0B6F3F0E-6A3C-4C7E-9A52-2F1D7B0C1A11',
  minimum_remittance_vnd: 500000,
  source_reference: 'Hop dong GHN 2026, phu luc COD',
  effective_from: '2026-12-01',
};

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

const body = (text: string) => parseThresholdBody(Buffer.from(text, 'utf8'));

test('AC-SET-02-02 rejects each invalid create body by field name without echoing values', () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ ...valid, merchant_id: 'SECRET-MARKER' }, 'merchant_id'],
    [{ ...valid, carrier_account_id: 'SECRET-MARKER' }, 'carrier_account_id'],
    [{ ...valid, minimum_remittance_vnd: -1 }, 'minimum_remittance_vnd'],
    [{ ...valid, minimum_remittance_vnd: 1000.5 }, 'minimum_remittance_vnd'],
    [{ ...valid, minimum_remittance_vnd: '500000' }, 'minimum_remittance_vnd'],
    [{ ...valid, minimum_remittance_vnd: 1_000_000_000_001 }, 'minimum_remittance_vnd'],
    [{ ...valid, source_reference: '   ' }, 'source_reference'],
    [{ ...valid, source_reference: 'a\u0000b' }, 'source_reference'],
    [{ ...valid, source_reference: '\u{1F600}'.repeat(513) }, 'source_reference'],
    [{ ...valid, effective_from: '2026-02-30' }, 'effective_from'],
  ];
  for (const [input, field] of cases)
    assert.equal(
      fieldOf(() => thresholdInput(input)),
      field
    );
  assert.equal(
    fieldOf(() => thresholdInput([])),
    'body'
  );
  assert.equal(
    fieldOf(() => thresholdInput({ ...valid, '': 1 })),
    'body'
  );
  const parsed = thresholdInput({ ...valid, source_reference: '  Phu luc COD ' });
  assert.equal(parsed.carrier_account_id, valid.carrier_account_id.toLowerCase());
  assert.equal(parsed.source_reference, 'Phu luc COD');
  assert.equal(parsed.effective_from.toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(thresholdInput({ ...valid, minimum_remittance_vnd: 0 }).minimum_remittance_vnd, 0);
  assert.equal(
    fieldOf(() => listInput({ page_size: '201' })),
    'page_size'
  );
  assert.equal(
    fieldOf(() => listInput({ carrier_account_id: ['a', 'b'] })),
    'carrier_account_id'
  );
});

test('AC-SET-02-02 the body reader rejects repeated keys and never rounds a money literal', () => {
  assert.throws(() => body('{"minimum_remittance_vnd":1,"minimum_remittance_vnd":2}'));
  assert.throws(() => body('{"a":1,"\\u0061":2}'));
  assert.throws(() => body('{"a":'));
  assert.throws(() => parseThresholdBody(Buffer.from([0x7b, 0xff, 0x7d])));
  for (const literal of ['500000.0', '5e5', '9007199254740993.5', '1E0']) {
    const parsed = body(`{"minimum_remittance_vnd":${literal}}`) as Record<string, number>;
    assert.ok(Number.isNaN(parsed.minimum_remittance_vnd), literal);
    assert.equal(
      fieldOf(() => thresholdInput({ ...valid, ...parsed })),
      'minimum_remittance_vnd'
    );
  }
  const ok = body(JSON.stringify(valid)) as Record<string, unknown>;
  assert.equal(thresholdInput(ok).minimum_remittance_vnd, 500000);
});

test('AC-SET-02-06 the threshold is tested on the account batch total plus carry, not per waybill', () => {
  // Every waybill is below the threshold, the account total is not: the whole batch is remitted.
  const met = evaluateAccountRemittance({
    waybill_cod_vnd: [200000, 150000, 180000],
    opening_carry_vnd: 0,
    minimum_remittance_vnd: 500000,
  });
  assert.deepEqual(met, {
    batch_total_vnd: 530000,
    due_vnd: 530000,
    outcome: 'REMIT',
    remit_vnd: 530000,
    closing_carry_vnd: 0,
  });
  // Below the threshold the whole due amount carries forward, opening carry included.
  const below = evaluateAccountRemittance({
    waybill_cod_vnd: [120000, 90000],
    opening_carry_vnd: 100000,
    minimum_remittance_vnd: 500000,
  });
  assert.equal(below.outcome, 'CARRY_FORWARD');
  assert.equal(below.remit_vnd, 0);
  assert.equal(below.closing_carry_vnd, 310000);
  // The opening carry lifts a small batch over the threshold; equality remits.
  const carried = evaluateAccountRemittance({
    waybill_cod_vnd: [190000],
    opening_carry_vnd: 310000,
    minimum_remittance_vnd: 500000,
  });
  assert.equal(carried.outcome, 'REMIT');
  assert.equal(carried.remit_vnd, 500000);
  assert.equal(carried.closing_carry_vnd, 0);
  const empty = { waybill_cod_vnd: [], opening_carry_vnd: 0, minimum_remittance_vnd: 1 };
  assert.equal(evaluateAccountRemittance(empty).outcome, 'CARRY_FORWARD');
  // Fractional, negative or inexact amounts are data errors, never rounded.
  for (const bad of [10.5, -1, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(
      () => evaluateAccountRemittance({ ...empty, waybill_cod_vnd: [bad] }),
      RangeError
    );
  }
  assert.throws(
    () =>
      evaluateAccountRemittance({
        ...empty,
        waybill_cod_vnd: [Number.MAX_SAFE_INTEGER],
        opening_carry_vnd: 1,
      }),
    RangeError
  );
  // A waybill whose amount is missing (an empty slot) stops the decision; reduce would skip it.
  const sparse = { waybill_cod_vnd: new Array<number>(1), opening_carry_vnd: 500 };
  assert.throws(
    () => evaluateAccountRemittance({ ...sparse, minimum_remittance_vnd: 500 }),
    RangeError
  );
});

function run(exception: unknown) {
  const sent: { status?: number; body?: Record<string, unknown>; headers: Record<string, string> } =
    { headers: {} };
  const res = {
    setHeader(name: string, value: string) {
      sent.headers[name.toLowerCase()] = value;
      return res;
    },
    status(code: number) {
      sent.status = code;
      return res;
    },
    end(text: string) {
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
  const original = console.error;
  console.error = () => undefined;
  try {
    new SettlementThresholdsExceptionFilter().catch(exception, host);
  } finally {
    console.error = original;
  }
  return sent;
}

test('AC-SET-02-07 errors are canonical; a stored amount out of range fails closed', () => {
  const session = run(new CanonicalApiException(401, 'SESSION_INVALID', 'x'));
  assert.equal(session.status, 401);
  assert.equal((session.body?.error as { next_action: string }).next_action, 'LOGIN');
  assert.equal(session.headers['cache-control'], 'private, no-store');
  assert.deepEqual(session.body?.meta, { correlation_id: 'corr-unit-1' });

  const crash = run(new Error('relation "settlement_threshold_versions" SECRET-MARKER'));
  assert.equal(crash.status, 500);
  assert.equal((crash.body?.error as { code: string }).code, 'INTERNAL_ERROR');
  assert.doesNotMatch(JSON.stringify(crash.body), /SECRET-MARKER|settlement_threshold_versions/);

  assert.equal(vnd(1_000_000_000_000n), 1_000_000_000_000);
  for (const stored of [-1n, 1_000_000_000_001n, 2n ** 63n - 1n]) {
    let thrown: unknown;
    try {
      vnd(stored);
    } catch (err) {
      thrown = err;
    }
    const answer = run(thrown);
    assert.equal(answer.status, 500);
    assert.equal((answer.body?.error as { retryable: boolean }).retryable, false);
  }
});
