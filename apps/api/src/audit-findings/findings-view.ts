import type { DiscrepancyStatusEnum, DiscrepancyTypeEnum } from '@prisma/client';
import type { AuditFinding, AuditFindingMetric, ShipmentFindings } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';

/** D4: at most this many findings are listed per waybill; `finding_count` is always the total. */
export const MAX_FINDINGS = 200;

type Rule = { title: string; description: string; metric: AuditFindingMetric };

/** The audit rule codes (D1–D7); other discrepancy types (R1_RETURN_GOODS) are not audit findings. */
export type FindingType = AuditFinding['rule']['code'];

/**
 * D3: what each stored finding type means and which figures explain it. The catalogue is fixed in
 * code (no tenant input), so a finding's explanation never depends on free text.
 */
export const FINDING_RULES: Readonly<Record<FindingType, Rule>> = Object.freeze({
  D1_WEIGHT: {
    title: 'Chênh lệch khối lượng',
    description: 'Khối lượng nhà vận chuyển tính cước khác khối lượng khai báo của vận đơn.',
    metric: 'WEIGHT_G',
  },
  D2_FREIGHT: {
    title: 'Chênh lệch cước chính',
    description: 'Cước nhà vận chuyển tính khác cước đã báo giá khi tạo vận đơn.',
    metric: 'FEE_VND',
  },
  D3_SURCHARGE: {
    title: 'Phụ phí ngoài báo giá',
    description: 'Đối soát tính phụ phí không có hoặc khác trong báo giá của vận đơn.',
    metric: 'FEE_VND',
  },
  D4_DUPLICATE: {
    title: 'Trừ phí trùng',
    description: 'Vận đơn bị tính phí nhiều lần trên đối soát của nhà vận chuyển.',
    metric: 'FEE_VND',
  },
  D5_COD_MISMATCH: {
    title: 'Lệch tiền thu hộ',
    description: 'Tiền thu hộ nhà vận chuyển báo khác tiền thu hộ của vận đơn.',
    metric: 'COD_VND',
  },
  D6_OVERDUE_COD: {
    title: 'Thu hộ quá hạn chưa trả',
    description: 'Vận đơn đã giao nhưng tiền thu hộ chưa được trả về đúng hạn.',
    metric: 'COD_VND',
  },
  D7_MISSING: {
    title: 'Thiếu trên đối soát',
    description: 'Vận đơn không có dòng nào trên đối soát của nhà vận chuyển.',
    metric: 'STATEMENT_ROW',
  },
});

/** D1–D7 only: the findings read is limited to these types, so a return discrepancy is never listed. */
export const FINDING_TYPES = Object.freeze(Object.keys(FINDING_RULES) as FindingType[]);

const isFindingType = (type: DiscrepancyTypeEnum): type is FindingType =>
  (FINDING_TYPES as readonly string[]).includes(type);

/** The shipment figures a finding is compared against. */
export type FindingShipment = {
  id: string;
  tracking_code: string;
  order_code: string;
  carrier_code: string;
  declared_weight_g: number;
  charged_weight_g: number | null;
  quoted_fee: bigint;
  charged_fee: bigint | null;
  cod_amount: bigint;
  cod_collected: bigint | null;
};

/** The carrier statement row a finding cites, read with its statement's tenant. */
export type FindingRow = {
  statement_id: string;
  line_number: number;
  tracking_code: string;
  fee_type: string;
  charged_weight_g: number;
  charged_fee: bigint;
  cod_collected: bigint;
  matched_shipment_id: string | null;
  statement: { merchant_id: string };
};

export type FindingRecord = {
  id: string;
  type: DiscrepancyTypeEnum;
  amount: bigint;
  status: DiscrepancyStatusEnum;
  created_at: Date;
  resolved_at: Date | null;
  statement_row: FindingRow | null;
};

/**
 * D5: money leaves as integer VND numbers. A figure outside the safe-integer range (or a negative
 * amount where only non-negative ones exist) cannot be shown exactly, so the request fails closed
 * with a non-retryable 500 instead of rounding an audit figure.
 */
export function safeInt(value: bigint | number, signed = false): number {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || (!signed && n < 0))
    throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Số liệu đối soát không hợp lệ', false);
  return n;
}

const opt = (value: bigint | number | null) => (value === null ? null : safeInt(value));

/**
 * D2: a cited row is evidence only when it belongs to this shop and to this waybill (matched to the
 * shipment or carrying its tracking code); a row of another shop or another waybill is never shown.
 */
function citedRow(merchant_id: string, s: FindingShipment, row: FindingRow | null) {
  if (!row || row.statement.merchant_id !== merchant_id) return null;
  return row.matched_shipment_id === s.id || row.tracking_code === s.tracking_code ? row : null;
}

/**
 * D3: expected comes from the shipment; observed from the eligible cited row, else the shipment
 * record, for every rule that has an observed figure (D7, missing from statements, has none).
 */
function figures(type: DiscrepancyTypeEnum, s: FindingShipment, row: FindingRow | null) {
  const pick = (fromRow: bigint | number | undefined, fromShipment: bigint | number | null) =>
    fromRow !== undefined
      ? { observed: safeInt(fromRow), source: 'STATEMENT_ROW' as const }
      : {
          observed: opt(fromShipment),
          source: fromShipment === null ? null : ('SHIPMENT' as const),
        };
  switch (type) {
    case 'D1_WEIGHT':
      return {
        expected: safeInt(s.declared_weight_g),
        ...pick(row?.charged_weight_g, s.charged_weight_g),
      };
    case 'D2_FREIGHT':
    case 'D3_SURCHARGE':
      return { expected: safeInt(s.quoted_fee), ...pick(row?.charged_fee, s.charged_fee) };
    case 'D4_DUPLICATE':
      return { expected: null, ...pick(row?.charged_fee, s.charged_fee) };
    case 'D5_COD_MISMATCH':
      return { expected: safeInt(s.cod_amount), ...pick(row?.cod_collected, s.cod_collected) };
    case 'D6_OVERDUE_COD':
      return { expected: safeInt(s.cod_amount), ...pick(row?.cod_collected, s.cod_collected) };
    default:
      return { expected: null, observed: null, source: null };
  }
}

export function findingView(
  merchant_id: string,
  s: FindingShipment,
  f: FindingRecord
): AuditFinding {
  if (!isFindingType(f.type))
    throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Số liệu đối soát không hợp lệ', false);
  const rule = FINDING_RULES[f.type];
  const row = citedRow(merchant_id, s, f.statement_row);
  const { expected, observed, source } = figures(f.type, s, row);
  return {
    finding_id: f.id,
    rule: { code: f.type, title: rule.title, description: rule.description },
    status: f.status,
    amount_vnd: safeInt(f.amount, true),
    created_at: f.created_at.toISOString(),
    resolved_at: f.resolved_at ? f.resolved_at.toISOString() : null,
    evidence: {
      metric: rule.metric,
      expected,
      observed,
      observed_source: source,
      statement_row: row
        ? { statement_id: row.statement_id, line_number: row.line_number, fee_type: row.fee_type }
        : null,
    },
  };
}

/** The waybill's findings: zero to many, oldest first, each with its rule and evidence. */
export function shipmentFindings(
  merchant_id: string,
  s: FindingShipment,
  records: FindingRecord[],
  total: number
): ShipmentFindings {
  const shown = records.slice(0, MAX_FINDINGS);
  return {
    shipment_id: s.id,
    tracking_code: s.tracking_code,
    order_code: s.order_code,
    carrier_code: s.carrier_code as ShipmentFindings['carrier_code'],
    finding_count: total,
    findings_truncated: total > shown.length,
    findings: shown.map((f) => findingView(merchant_id, s, f)),
  };
}
