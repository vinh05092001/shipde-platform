import type { RateTestExample as StoredExample } from '@prisma/client';
import type { RateTestExample, RateTestExampleList } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { calculateRate, type RateTerms } from './rate-calculation';
import type { Zone } from './rate-version-input';

/** A stored total outside 0..2^53-1 cannot be returned exactly, so the read fails closed. */
function vnd(value: bigint): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Dữ liệu ví dụ không hợp lệ', false);
  }
  return Number(value);
}

export function toRateTestExample(row: StoredExample): RateTestExample {
  const box =
    row.length_cm !== null && row.width_cm !== null && row.height_cm !== null
      ? { length: row.length_cm, width: row.width_cm, height: row.height_cm }
      : null;
  return {
    id: row.id,
    version_id: row.version_id,
    name: row.name,
    zone: row.zone as Zone,
    actual_weight_g: row.actual_weight_g,
    dimensions_cm: box,
    expected_total_vnd: row.expected_total_vnd === null ? null : vnd(row.expected_total_vnd),
    created_by: row.created_by,
    created_at: row.created_at.toISOString(),
  };
}

export type RateTestExampleResult = RateTestExampleList['items'][number];

/**
 * D8: an example passes when the A1 calculation on the version's terms gives CALCULATED with
 * exactly the expected total, or DATA_INCOMPLETE when no total was expected.
 */
export function runExample(terms: RateTerms, example: RateTestExample): RateTestExampleResult {
  const calculation = calculateRate(terms, {
    zone: example.zone,
    actual_weight_g: example.actual_weight_g,
    dimensions_cm: example.dimensions_cm,
  });
  const passed =
    example.expected_total_vnd === null
      ? calculation.outcome === 'DATA_INCOMPLETE'
      : calculation.outcome === 'CALCULATED' &&
        calculation.total_vnd === example.expected_total_vnd;
  return { example, calculation, passed };
}

/** D11: every example re-run now, oldest first, with a pass/fail summary. */
export function runExamples(terms: RateTerms, rows: StoredExample[]): RateTestExampleList {
  const items = [...rows]
    .sort((a, b) => a.created_at.getTime() - b.created_at.getTime() || a.id.localeCompare(b.id))
    .map((row) => runExample(terms, toRateTestExample(row)));
  const passed = items.filter((item) => item.passed).length;
  return { items, summary: { total: items.length, passed, failed: items.length - passed } };
}

/**
 * D12: the approval gate. Any failing example is 409 RATE_EXAMPLES_FAILED naming the failing
 * example ids only (never a name or an amount); the caller writes nothing.
 */
export function assertExamplesPass(terms: RateTerms, rows: StoredExample[]): number {
  const { items } = runExamples(terms, rows);
  const failed = items.filter((item) => !item.passed).map((item) => item.example.id);
  if (failed.length > 0) {
    throw new CanonicalApiException(
      409,
      'RATE_EXAMPLES_FAILED',
      'Có ví dụ kiểm thử không khớp với biểu giá',
      false,
      undefined,
      failed.map((id) => ({ field: 'examples', code: 'EXPECTATION_MISMATCH', message: id }))
    );
  }
  return items.length;
}
