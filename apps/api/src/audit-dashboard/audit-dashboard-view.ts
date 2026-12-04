import type { ShipmentStatusEnum } from '@prisma/client';
import type { AuditDashboard, AuditDiscrepancyType, AuditMoneyLevel } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { vnd } from '../cod-ledger/cod-ledger-view';

export const SHIPMENT_STATUSES: readonly ShipmentStatusEnum[] = [
  'DRAFT',
  'PICKING',
  'IN_TRANSIT',
  'OUT_FOR_DELIVERY',
  'DELIVERED',
  'RETURNING',
  'RETURNED',
  'CANCELLED',
  'LOST',
  'DAMAGED',
];
export const DISCREPANCY_TYPES: readonly AuditDiscrepancyType[] = [
  'D1_WEIGHT',
  'D2_FREIGHT',
  'D3_SURCHARGE',
  'D4_DUPLICATE',
  'D5_COD_MISMATCH',
  'D6_OVERDUE_COD',
  'D7_MISSING',
];
/** D5: a finding stays open until it is waived or resolved. */
export const OPEN_FINDING = ['OPEN', 'CONFIRMED', 'DISPUTED', 'CARRIED_FORWARD'] as const;
/** D6: verified money is a finding a reviewer confirmed, disputed or carried forward. */
export const VERIFIED_FINDING = ['CONFIRMED', 'DISPUTED', 'CARRIED_FORWARD'] as const;
/** D6: the carrier accepted the claim (a closed claim keeps its accepted amount). */
export const ACCEPTED_CLAIM = ['ACCEPTED', 'CLOSED'] as const;
export const IMPORT_LINE_STATUSES = ['VALID', 'WARNING', 'ERROR'] as const;

/** One grouped count as Prisma returns it. */
export type Counted<K extends string> = { key: K; count: number };
/** One money level read from the database: matching rows and their summed amount. */
export type MoneyRead = { count: number; amount: bigint | null };

export type DashboardReads = {
  /** Null for a branch- or warehouse-scoped reader (D4). */
  quality: {
    statementRows: Counted<string>[];
    importLines: Counted<string>[];
  } | null;
  statuses: Counted<string>[];
  findings: Array<{ type: string; status: string; count: number }>;
  money: Record<AuditMoneyLevel, MoneyRead>;
};

const countOf = (rows: Counted<string>[], key: string) =>
  rows.filter((r) => r.key === key).reduce((sum, r) => sum + r.count, 0);

const level = (m: MoneyRead) => ({ count: m.count, amount_vnd: vnd(m.amount ?? 0n) });

/**
 * Assembles the dashboard from grouped reads. Every enum value is listed, zero included, in a fixed
 * order, so a missing group is visibly zero rather than absent. The four money levels stay separate
 * and are never summed into one figure (TEST-STRATEGY, SCR-AUD-01).
 */
export function dashboardView(r: DashboardReads): AuditDashboard {
  const open = new Set<string>(OPEN_FINDING);
  return {
    data_quality: r.quality && {
      statement_rows: {
        matched_exact: countOf(r.quality.statementRows, 'MATCHED_EXACT'),
        matched_fuzzy: countOf(r.quality.statementRows, 'MATCHED_FUZZY'),
        unmatched: countOf(r.quality.statementRows, 'UNMATCHED'),
        ambiguous: countOf(r.quality.statementRows, 'AMBIGUOUS'),
      },
      import_lines: {
        valid: countOf(r.quality.importLines, 'VALID'),
        warning: countOf(r.quality.importLines, 'WARNING'),
        error: countOf(r.quality.importLines, 'ERROR'),
      },
    },
    shipment_statuses: SHIPMENT_STATUSES.map((status) => ({
      status,
      count: countOf(r.statuses, status),
    })),
    findings: DISCREPANCY_TYPES.map((type) => {
      const mine = r.findings.filter((f) => f.type === type);
      const sum = (rows: typeof mine) => rows.reduce((n, f) => n + f.count, 0);
      return {
        type,
        open_count: sum(mine.filter((f) => open.has(f.status))),
        closed_count: sum(mine.filter((f) => !open.has(f.status))),
      };
    }),
    money_levels: {
      suspected: level(r.money.suspected),
      verified: level(r.money.verified),
      carrier_accepted: level(r.money.carrier_accepted),
      bank_received: level(r.money.bank_received),
    },
  };
}

/** D9: the dashboard takes no query parameters; any key is refused without echoing it. */
export function dashboardQuery(query: Record<string, unknown>): void {
  if (Object.keys(query).length === 0) return;
  throw new CanonicalApiException(
    400,
    'VALIDATION_ERROR',
    'Tham số bảng kiểm toán không hợp lệ',
    false,
    undefined,
    [{ field: 'query', code: 'UNKNOWN_FIELD', message: 'Kiểm tra trường này' }]
  );
}
