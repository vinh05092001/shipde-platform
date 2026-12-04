// FEAT-IMP-02 D6 (round 8): the SQL aggregates are pinned to the stored lines they are taken from,
// and a lost line (D3) is only reported when the loss of lines from a writer output explains the
// stored import; anything else is 500.

import type { ReplayedLine, ReplayHeader } from './statement-validation-replay';
import { check } from './statement-validation-checks';

const MAX_LINE_VND = 9_999_999_999;
const FEES_PER_LINE = 6;

type Tally = {
  stored: number;
  valid: number;
  warning: number;
  error: number;
  blockingLines: number;
  warningLines: number;
  maxRow: number;
};
type BatchRow = { ref: string; n: number; blocking: number; cod: number; fee: number };
type Group = {
  severity: string;
  field: string;
  code: string;
  issue_count: number;
  line_count: number;
  first_rows: number[];
};
type Shape = { status: unknown; blocking: unknown; issued: unknown; line_count: unknown };

const bySeverity = (l: ReplayedLine, s: string) => l.issues.some((i) => i.severity === s);
const amount = (v: unknown) => (typeof v === 'string' ? Number(v) : 0);

/** Each aggregate equals the one computed from the stored lines of the same snapshot. */
export function pinAggregates(
  lines: ReplayedLine[],
  t: Tally & { minRow: number },
  batches: BatchRow[],
  shapes: Shape[],
  groups: Group[]
) {
  const n = (keep: (l: ReplayedLine) => boolean) => lines.filter(keep).length;
  const rows = lines.map((l) => l.row);
  check(t.stored === lines.length && t.minRow === (rows.length ? rows[0] : 1));
  check(t.maxRow === (rows.length ? rows[rows.length - 1] : 0));
  for (const s of ['VALID', 'WARNING', 'ERROR'] as const) {
    check(t[s.toLowerCase() as 'valid'] === n((l) => l.cells.status === s));
  }
  check(t.blockingLines === n((l) => bySeverity(l, 'BLOCKING')));
  check(t.warningLines === n((l) => bySeverity(l, 'WARNING')));
  const perBatch = new Map<string, BatchRow>();
  for (const l of lines) {
    if (typeof l.cells.batch_ref !== 'string') continue;
    const ref = l.cells.batch_ref;
    const b = perBatch.get(ref) ?? { ref, n: 0, blocking: 0, cod: 0, fee: 0 };
    b.n += 1;
    b.blocking += bySeverity(l, 'BLOCKING') ? 1 : 0;
    b.cod += amount(l.cells.cod_vnd);
    b.fee += amount(l.cells.fee_total_vnd);
    perBatch.set(ref, b);
  }
  check(batches.length === perBatch.size);
  for (const b of batches) {
    const own = perBatch.get(b.ref);
    check(!!own && own.n === b.n && own.blocking === b.blocking);
    check(own?.cod === b.cod && own?.fee === b.fee);
  }
  const shapeOf = new Map<string, number>();
  for (const l of lines) {
    const k = `${l.cells.status}:${bySeverity(l, 'BLOCKING')}:${l.issues.length > 0}`;
    shapeOf.set(k, (shapeOf.get(k) ?? 0) + 1);
  }
  check(shapes.length === shapeOf.size);
  for (const s of shapes) {
    check(shapeOf.get(`${s.status}:${s.blocking}:${s.issued}`) === s.line_count);
  }
  const groupOf = new Map<string, { issues: number; rows: number[] }>();
  for (const l of lines) {
    for (const i of l.issues) {
      const k = `${i.severity}\u0000${i.field}\u0000${i.code}`;
      const g = groupOf.get(k) ?? { issues: 0, rows: [] };
      g.issues += 1;
      if (g.rows[g.rows.length - 1] !== l.row) g.rows.push(l.row);
      groupOf.set(k, g);
    }
  }
  check(groups.length === groupOf.size);
  for (const g of groups) {
    const own = groupOf.get(`${g.severity}\u0000${g.field}\u0000${g.code}`);
    check(!!own && own.issues === g.issue_count && own.rows.length === g.line_count);
    const first = own?.rows.slice(0, 5) ?? [];
    check(first.length === g.first_rows.length && first.every((r, i) => r === g.first_rows[i]));
  }
}

/**
 * D3 under D6 (round 8): fewer lines are stored than declared. That is reported (200,
 * `LINES_UNACCOUNTED`) only when losing lines from a writer output explains it; the stored lines
 * themselves were already replayed (`replayStored`). Every batch with lost lines: its stored sums
 * within its totals and the lost lines' amounts; a MATCHED or MISMATCH batch lost only non-ERROR
 * lines; an UNVERIFIABLE batch without a stored blocking line lost at least one ERROR line, and
 * every line of a batch with a null declared total is an ERROR line (the first carries REQUIRED or
 * INVALID_AMOUNT on that column, every later one either that or BATCH_TOTAL_INCONSISTENT). Lines
 * outside every batch record were ERROR lines without a reference. The recorded status counts
 * cover the stored ones and the lost lines' required statuses.
 */
export function lostLines(h: ReplayHeader, lines: ReplayedLine[], anchored: ReadonlySet<string>) {
  const n = (s: string) => lines.filter((l) => l.cells.status === s).length;
  const lostError = h.errorLines - n('ERROR');
  const lostOther = h.declared - h.errorLines - n('VALID') - n('WARNING');
  check(lostError >= 0 && h.warningLines >= n('WARNING'));
  check(h.declared - h.errorLines - h.warningLines >= n('VALID'));
  let inBatches = 0;
  let needError = 0;
  let needOther = 0;
  // Grouped once: a per-record filter would be O(records x lines) on a 49 999-line import.
  const byRef = new Map<unknown, ReplayedLine[]>();
  for (const l of lines) {
    const own = byRef.get(l.cells.batch_ref);
    if (own) own.push(l);
    else byRef.set(l.cells.batch_ref, [l]);
  }
  for (const r of h.records) {
    if (!anchored.has(r.batch_ref)) continue;
    const own = byRef.get(r.batch_ref) ?? [];
    const lost = r.line_count - own.length;
    inBatches += lost;
    const cod = own.reduce((s, l) => s + amount(l.cells.cod_vnd), 0);
    const fee = own.reduce((s, l) => s + amount(l.cells.fee_total_vnd), 0);
    check(cod <= r.cod_total_vnd && r.cod_total_vnd - cod <= lost * MAX_LINE_VND);
    check(fee <= r.fee_total_vnd && r.fee_total_vnd - fee <= lost * FEES_PER_LINE * MAX_LINE_VND);
    if (r.declared_cod_total_vnd === null || r.declared_fee_total_vnd === null) needError += lost;
    else if (r.control_status !== 'UNVERIFIABLE') needOther += lost;
    else if (!own.some((l) => bySeverity(l, 'BLOCKING'))) needError += 1;
  }
  const outside = h.declared - lines.length - inBatches;
  check(outside >= 0 && needError + outside <= lostError && needOther <= lostOther);
}
