import type {
  SettlementLineDrillDown,
  SettlementLineDrillDownFile,
  SettlementLineDrillDownRule,
  SettlementLineDrillDownSource,
} from '@shipde/contracts';
import { toSignedVnd, toWaybill } from '../settlement-batches/batch-waybills';

/** D12: the rule that turns a line's COD and fee total into its net (FEAT-BAT-01 D16). */
export const SETTLEMENT_LINE_RULE_ID = 'FEAT-BAT-01/D16' as const;

/** The staged statement line a settlement line was promoted from, as the drill-down selects it. */
export interface SourceLineRecord {
  id: string;
  row_number: number;
  status: string;
  raw_sha256: string;
  waybill: string | null;
  source_order_id: string | null;
  batch_ref: string | null;
  reported_on: Date | null;
  fee_base_vnd: bigint | null;
  fee_surcharge_vnd: bigint | null;
  fee_cod_vnd: bigint | null;
  fee_insurance_vnd: bigint | null;
  fee_return_vnd: bigint | null;
  fee_vat_vnd: bigint | null;
  fee_total_vnd: bigint | null;
  import: {
    id: string;
    revision: number;
    status: string;
    file_sha256: string;
    mapping_version: number;
    normalization_version: number;
    created_at: Date;
  };
}

/** One settlement line with its source line (D11, D13). */
export interface LineRecord {
  id: string;
  row_number: number;
  waybill: string;
  cod_vnd: bigint;
  fee_total_vnd: bigint;
  import_line: SourceLineRecord;
}

/** D13: the promotion of the line's import, when one was recorded. */
export interface PromotionRecord {
  promoted_at: Date;
  raw_source_file_id: string | null;
}

/** A PostgreSQL `date` column read by Prisma: midnight UTC, shown as YYYY-MM-DD. */
const day = (value: Date) => value.toISOString().slice(0, 10);
/** A carrier-reported amount: exact integer VND, null when the carrier left it out (D12). */
const amount = (value: bigint | null) => (value === null ? null : toSignedVnd(value));

/** D12: net is COD minus the fee total; the components are shown as the carrier reported them. */
export function lineRule(s: SourceLineRecord): SettlementLineDrillDownRule {
  return {
    rule_id: SETTLEMENT_LINE_RULE_ID,
    fee_components: {
      base_vnd: amount(s.fee_base_vnd),
      surcharge_vnd: amount(s.fee_surcharge_vnd),
      cod_fee_vnd: amount(s.fee_cod_vnd),
      insurance_vnd: amount(s.fee_insurance_vnd),
      return_vnd: amount(s.fee_return_vnd),
      vat_vnd: amount(s.fee_vat_vnd),
      total_vnd: amount(s.fee_total_vnd),
    },
  };
}

/** D13: where the line sits in the staged statement; the raw payload and issues stay behind. */
export function sourceLine(s: SourceLineRecord): SettlementLineDrillDownSource {
  return {
    import_line_id: s.id,
    row_number: s.row_number,
    line_status: s.status,
    waybill: s.waybill,
    source_order_id: s.source_order_id,
    batch_ref: s.batch_ref,
    reported_on: s.reported_on ? day(s.reported_on) : null,
    row_sha256: s.raw_sha256,
  };
}

/** D13: the imported file revision and its promotion; no storage path or file name. */
export function sourceFile(
  s: SourceLineRecord,
  promotion: PromotionRecord | null
): SettlementLineDrillDownFile {
  return {
    import_id: s.import.id,
    revision: s.import.revision,
    import_status: s.import.status,
    file_sha256: s.import.file_sha256,
    mapping_version: s.import.mapping_version,
    normalization_version: s.import.normalization_version,
    imported_at: s.import.created_at.toISOString(),
    promoted_at: promotion ? promotion.promoted_at.toISOString() : null,
    raw_source_file_id: promotion?.raw_source_file_id ?? null,
  };
}

/** D11: the summary is the batch list's own row builder over the same stored line. */
export function lineDrillDown(
  line: LineRecord,
  promotion: PromotionRecord | null
): SettlementLineDrillDown {
  return {
    summary: toWaybill(line),
    rule: lineRule(line.import_line),
    source_line: sourceLine(line.import_line),
    file: sourceFile(line.import_line, promotion),
  };
}
