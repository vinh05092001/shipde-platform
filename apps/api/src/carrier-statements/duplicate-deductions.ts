import type { CarrierStatementDeductionFinding } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { FEE_COLUMNS, type FeeColumn } from './statement-lines';

/** FEAT-AUD-05 D3: the repetition rule; returned with every answer so a later rule is visible. */
export const DEDUCTION_RULE_VERSION = 1;
/** D6: one answer lists the first findings and entries; counts and totals cover all of them. */
export const FINDING_LIMIT = 200;
export const ENTRY_LIMIT = 20;

/** One FeeComponentCategory per IMP-04 fee column. */
const COMPONENT: Record<FeeColumn, CarrierStatementDeductionFinding['fee_component']> = {
  fee_base_vnd: 'BASE',
  fee_surcharge_vnd: 'SURCHARGE',
  fee_cod_vnd: 'COD',
  fee_insurance_vnd: 'INSURANCE',
  fee_return_vnd: 'RETURN',
  fee_vat_vnd: 'VAT',
};

/** A stored statement line as the ledger reads it (BIGINT amounts, never rounded). */
export interface LedgerLine {
  id: string;
  row_number: number;
  waybill: string | null;
  batch_ref: string | null;
  reported_on: Date | null;
  raw_sha256: string;
  fees: Record<FeeColumn, bigint | null>;
}

interface Entry {
  line: LedgerLine;
  amount: bigint;
}

/** D5: integer VND leaves BIGINT only as a safe integer; anything else fails closed. */
export function vnd(amount: bigint): number {
  if (amount < 0n || amount > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new CanonicalApiException(
      500,
      'INTERNAL_ERROR',
      'Số tiền vượt giới hạn xử lý an toàn',
      false
    );
  }
  return Number(amount);
}

function kindOf(entries: Entry[]): CarrierStatementDeductionFinding['kind'] {
  const [first, ...rest] = entries;
  if (rest.every((e) => e.line.raw_sha256 === first.line.raw_sha256)) return 'IDENTICAL_LINE';
  if (rest.every((e) => e.amount === first.amount)) return 'SAME_AMOUNT';
  return 'DIFFERENT_AMOUNT';
}

function toFinding(waybill: string, column: FeeColumn, entries: Entry[]) {
  const total = entries.reduce((sum, e) => sum + e.amount, 0n);
  const repeat = total - entries[0].amount;
  const finding: CarrierStatementDeductionFinding = {
    waybill,
    fee_component: COMPONENT[column],
    kind: kindOf(entries),
    occurrence_count: entries.length,
    charged_total_vnd: vnd(total),
    suspected_repeat_vnd: vnd(repeat),
    entries: entries.slice(0, ENTRY_LIMIT).map((e, i) => ({
      line_id: e.line.id,
      row_number: e.line.row_number,
      batch_ref: e.line.batch_ref,
      reported_on: e.line.reported_on ? e.line.reported_on.toISOString().slice(0, 10) : null,
      amount_vnd: vnd(e.amount),
      raw_sha256: e.line.raw_sha256,
      occurrence: i === 0 ? 'FIRST' : 'REPEAT',
    })),
    entries_truncated: entries.length > ENTRY_LIMIT,
  };
  return { finding, repeat };
}

/**
 * D3 (pure): within one statement import, a fee component charged (amount > 0) to the same waybill
 * on more than one line is an abnormal repetition. The first line in row order is the expected
 * charge; every later one is a suspected repeat, never a verdict. Lines are the caller's usable
 * ledger lines (not ERROR, with a waybill); findings come in order of their first row, then fee
 * component order.
 */
export function detectDuplicateDeductions(lines: LedgerLine[]) {
  const groups = new Map<string, { waybill: string; column: FeeColumn; entries: Entry[] }>();
  const ordered = [...lines].sort((a, b) => a.row_number - b.row_number);
  for (const line of ordered) {
    if (!line.waybill) continue;
    for (const column of FEE_COLUMNS) {
      const amount = line.fees[column];
      if (amount === null || amount <= 0n) continue;
      const key = `${line.waybill}\u0000${column}`;
      const group = groups.get(key) ?? { waybill: line.waybill, column, entries: [] };
      group.entries.push({ line, amount });
      groups.set(key, group);
    }
  }
  const findings: CarrierStatementDeductionFinding[] = [];
  let repeatTotal = 0n;
  for (const { waybill, column, entries } of groups.values()) {
    if (entries.length < 2) continue;
    const { finding, repeat } = toFinding(waybill, column, entries);
    findings.push(finding);
    repeatTotal += repeat;
  }
  return {
    finding_count: findings.length,
    suspected_repeat_total_vnd: vnd(repeatTotal),
    findings: findings.slice(0, FINDING_LIMIT),
    findings_truncated: findings.length > FINDING_LIMIT,
  };
}
