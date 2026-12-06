import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { decodeDuplicateDeductions } from '../features/duplicate-deductions/duplicate-deductions-api';

const IMPORT_ID = '11111111-1111-4111-8111-111111111111';
const ACCOUNT_ID = '22222222-2222-4222-8222-222222222222';
const LINE_1 = '33333333-3333-4333-8333-333333333333';
const LINE_2 = '44444444-4444-4444-8444-444444444444';
const HASH_A = 'a'.repeat(64);

function sampleReport(overrides: Record<string, unknown> = {}) {
  return {
    import_id: IMPORT_ID,
    carrier_account_id: ACCOUNT_ID,
    revision: 2,
    import_status: 'STAGED',
    rule_version: 1,
    line_count: 100,
    scanned_line_count: 98,
    excluded_line_count: 2,
    finding_count: 1,
    suspected_repeat_total_vnd: 25000,
    findings: [
      {
        waybill: 'GHN555666',
        fee_component: 'BASE',
        kind: 'IDENTICAL_LINE',
        occurrence_count: 2,
        charged_total_vnd: 50000,
        suspected_repeat_vnd: 25000,
        entries: [
          {
            line_id: LINE_1,
            row_number: 5,
            batch_ref: 'B-01',
            reported_on: '2026-12-04',
            amount_vnd: 25000,
            raw_sha256: HASH_A,
            occurrence: 'FIRST',
          },
          {
            line_id: LINE_2,
            row_number: 19,
            batch_ref: 'B-02',
            reported_on: '2026-12-05',
            amount_vnd: 25000,
            raw_sha256: HASH_A,
            occurrence: 'REPEAT',
          },
        ],
        entries_truncated: false,
      },
    ],
    findings_truncated: false,
    ...overrides,
  };
}

describe('duplicate-deductions-api', () => {
  it('decodes valid duplicate-deduction report with FIRST and REPEAT entries', () => {
    const decoded = decodeDuplicateDeductions(sampleReport());
    assert.equal(decoded.finding_count, 1);
    assert.equal(decoded.suspected_repeat_total_vnd, 25000);
    assert.equal(decoded.findings[0].kind, 'IDENTICAL_LINE');
    assert.equal(decoded.findings[0].entries[0].occurrence, 'FIRST');
    assert.equal(decoded.findings[0].entries[1].occurrence, 'REPEAT');
  });

  it('rejects broken occurrence order, repeat exceeding charged total, bad SHA-256, and unknown keys', () => {
    const badOrder = sampleReport();
    badOrder.findings[0].entries[0].occurrence = 'REPEAT';
    assert.throws(() => decodeDuplicateDeductions(badOrder));

    const badSum = sampleReport();
    badSum.findings[0].suspected_repeat_vnd = 60000;
    assert.throws(() => decodeDuplicateDeductions(badSum));

    const badHash = sampleReport();
    badHash.findings[0].entries[0].raw_sha256 = 'short';
    assert.throws(() => decodeDuplicateDeductions(badHash));

    assert.throws(() => decodeDuplicateDeductions(sampleReport({ unexpected: true })));
  });

  it('fails closed on synthetic or internally inconsistent evidence', () => {
    // Line count mismatch: scanned + excluded !== line_count
    assert.throws(() =>
      decodeDuplicateDeductions(
        sampleReport({ line_count: 100, scanned_line_count: 90, excluded_line_count: 2 })
      )
    );

    // Non-truncated findings length !== finding_count
    assert.throws(() => decodeDuplicateDeductions(sampleReport({ finding_count: 2 })));
    assert.throws(() => decodeDuplicateDeductions(sampleReport({ finding_count: 0 })));

    // Truncated flag with count <= 200
    assert.throws(() =>
      decodeDuplicateDeductions(sampleReport({ findings_truncated: true, finding_count: 1 }))
    );

    // Zero findings with non-zero suspected_repeat_total_vnd
    assert.throws(() =>
      decodeDuplicateDeductions(
        sampleReport({ finding_count: 0, findings: [], suspected_repeat_total_vnd: 1000 })
      )
    );

    // Non-truncated suspected_repeat_total_vnd !== sum(findings.suspected_repeat_vnd)
    assert.throws(() =>
      decodeDuplicateDeductions(sampleReport({ suspected_repeat_total_vnd: 30000 }))
    );

    // Non-truncated entries length !== occurrence_count
    const badOcc = sampleReport();
    badOcc.findings[0].occurrence_count = 3;
    assert.throws(() => decodeDuplicateDeductions(badOcc));

    // Non-increasing row_number order
    const badRows = sampleReport();
    badRows.findings[0].entries[1].row_number = 5;
    assert.throws(() => decodeDuplicateDeductions(badRows));

    // IDENTICAL_LINE with mismatched SHA-256 hashes
    const badIdentical = sampleReport();
    badIdentical.findings[0].entries[1].raw_sha256 = 'b'.repeat(64);
    assert.throws(() => decodeDuplicateDeductions(badIdentical));

    // SAME_AMOUNT with differing entry amounts
    const badSameAmount = sampleReport();
    badSameAmount.findings[0].kind = 'SAME_AMOUNT';
    badSameAmount.findings[0].entries[1].amount_vnd = 15000;
    badSameAmount.findings[0].charged_total_vnd = 40000;
    badSameAmount.findings[0].suspected_repeat_vnd = 15000;
    badSameAmount.suspected_repeat_total_vnd = 15000;
    assert.throws(() => decodeDuplicateDeductions(badSameAmount));

    // Non-truncated charged_total_vnd mismatch
    const badCharged = sampleReport();
    badCharged.findings[0].charged_total_vnd = 55000;
    assert.throws(() => decodeDuplicateDeductions(badCharged));
  });
});
