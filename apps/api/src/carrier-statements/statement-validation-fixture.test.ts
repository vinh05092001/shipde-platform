import { type StatementLine, validateStatement } from './statement-lines';
import {
  type BatchLineRow,
  buildValidationReport,
  type IssueGroupRow,
  type LineTally,
} from './statement-validation';

export const HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
export const L1 = 'GH123,SO-1,B1,2026-11-30,150000,22000,1000,3000,0,0,2600,500,150000,48950';
export const L2 = 'GH124,,B1,2026-11-30,0,18000,0,0,500,0,1850,1200,150000,48950';
export const ONE = L1.replace('150000,48950', '150000,28600');
export const ID = '6f1c1c2e-8f5e-4a59-9a43-2c1d7f0b9e11';
export const ACCOUNT = '0b8f9d6a-3c2e-4f1b-8a7d-5e6f7a8b9c0d';

/** What the importer stores (FEAT-IMP-04), and what the SQL tally and groups read back from it. */
export function stage(csv: string, keep = (_l: StatementLine) => true) {
  const out = validateStatement(csv);
  const n = (s: string) => out.lines.filter((l) => l.status === s).length;
  const header = {
    id: ID,
    carrier_account_id: ACCOUNT,
    revision: 1,
    status: out.status as string,
    line_count: out.lines.length,
    error_line_count: n('ERROR'),
    warning_line_count: n('WARNING'),
    batches: JSON.parse(JSON.stringify(out.batches)) as unknown,
  };
  const lines = out.lines.filter(keep);
  const has = (l: StatementLine, s: string) => l.issues.some((i) => i.severity === s);
  const rowNumbers = lines.map((l) => l.row_number);
  const tally: LineTally = {
    stored: lines.length,
    valid: lines.filter((l) => l.status === 'VALID').length,
    warning: lines.filter((l) => l.status === 'WARNING').length,
    error: lines.filter((l) => l.status === 'ERROR').length,
    unknown_status: 0,
    error_with_blocking: lines.filter((l) => l.status === 'ERROR' && has(l, 'BLOCKING')).length,
    warning_with_warning_only: lines.filter(
      (l) => l.status === 'WARNING' && has(l, 'WARNING') && !has(l, 'BLOCKING')
    ).length,
    blocking_lines: lines.filter((l) => has(l, 'BLOCKING')).length,
    warning_lines: lines.filter((l) => has(l, 'WARNING')).length,
    min_row: rowNumbers.length ? Math.min(...rowNumbers) : 1,
    max_row: Math.max(0, ...rowNumbers),
    malformed_issues: 0,
    missing_batch_ref: lines.filter((l) => l.status !== 'ERROR' && !l.batch_ref).length,
  };
  const groups = new Map<string, IssueGroupRow & { rows: Set<number> }>();
  for (const l of lines) {
    for (const i of l.issues) {
      const k = `${i.severity}|${i.field}|${i.code}`;
      const g = groups.get(k) ?? {
        ...i,
        issue_count: 0,
        line_count: 0,
        first_rows: [],
        rows: new Set(),
      };
      g.issue_count = (g.issue_count as number) + 1;
      g.rows.add(l.row_number);
      groups.set(k, g);
    }
  }
  const rows = [...groups.values()].map(({ rows: r, ...g }) => {
    const sorted = [...r].sort((a, b) => a - b);
    return { ...g, line_count: sorted.length, first_rows: sorted.slice(0, 5) };
  });
  const perBatch = new Map<string, number>();
  for (const l of lines) {
    if (l.batch_ref) perBatch.set(l.batch_ref, (perBatch.get(l.batch_ref) ?? 0) + 1);
  }
  const lineBatches: BatchLineRow[] = [...perBatch].map(([batch_ref, line_count]) => ({
    batch_ref,
    line_count,
  }));
  return { header, tally, groups: rows.reverse(), lineBatches };
}

export type Staged = ReturnType<typeof stage>;

export const report = (s: Staged) =>
  buildValidationReport(s.header, s.tally, s.groups, s.lineBatches);
