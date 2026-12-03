import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateStatement } from './statement-lines';
import { type StoredLineRow, StoredValidationError } from './statement-validation';
import {
  failsClosed,
  HEADER,
  randomFile,
  report,
  rng,
  type Staged,
  stage,
  stageOutput,
  stageStored,
} from './statement-validation-fixture.test';

// FEAT-IMP-02 D3 under D6 round 9: a lost line is reported only when the missing rows can be the
// earlier lines the stored flags need (one row = one batch, one waybill, one row number), and the
// replay adds exactly those rows, never more than are missing.

type Issue = { field: string; code: string; severity: string };
const DUP: Issue = { field: 'waybill', code: 'DUPLICATE_WAYBILL', severity: 'WARNING' };
const line = (waybill: string, declared = '0,0') =>
  `${waybill},,B1,2026-11-30,0,0,0,0,0,0,0,500,${declared}`;
const rows = (fn: (lines: StoredLineRow[], h: Staged['header']) => void) => (x: Staged) => {
  fn(x.lines, x.header);
  Object.assign(x, stageStored(x.header, x.lines));
};
const flagDuplicate = (at: number) =>
  rows((lines, h) => {
    const l = lines[at];
    l.issues = [...((l.issues ?? []) as Issue[]), DUP];
    if (l.status === 'VALID') {
      l.status = 'WARNING';
      h.warning_line_count += 1;
    }
  });
const lost = (s: Staged) => report(s).blocking_reasons.includes('LINES_UNACCOUNTED');

test('AC-IMP-02-03 a maximum-size import with one lost line reads as D3, not 500 (round 8 finding 1)', () => {
  // Exact repro: 49 999 data rows, one batch, one waybill, zero amounts and totals, a weight. Row 1
  // is VALID, every later row a DUPLICATE_WAYBILL WARNING; row 1 is lost. The replay may add only
  // the one missing row, so it stays within the parser's 50 000 records (header included).
  const csv = [HEADER, ...Array.from({ length: 49_999 }, () => line('GH1'))].join('\n');
  const s = stage(csv, (l) => l.row_number !== 1);
  assert.equal(s.lines.length, 49_998);
  assert.equal(s.header.line_count, 49_999);
  assert.ok(lost(s));
});

test('AC-IMP-02-04 duplicate flags the lost rows cannot explain fail closed (round 8 finding 2)', () => {
  // Exact repro: STAGED, MATCHED, zero totals, three declared lines, two warnings, no errors;
  // rows 2 (A) and 3 (B) stored, each with DUPLICATE_WAYBILL. One lost row cannot be the earlier
  // A and the earlier B.
  const base = stage([HEADER, line('A'), line('A'), line('B')].join('\n'), (l) => l.row_number > 1);
  assert.equal(base.header.status, 'STAGED');
  assert.ok(lost(base));
  failsClosed(base, {
    'B flagged as a duplicate too (exact repro)': flagDuplicate(1),
  });
  // A lost row must lie below the line it explains: with no free row number below it, 500.
  const gap = stage(
    [HEADER, line('X'), line('A'), line('A'), line('Z')].join('\n'),
    (l) => l.row_number !== 2
  );
  assert.ok(lost(gap));
  failsClosed(gap, {
    'the duplicate moved to row 2, the lost row then above it': rows((lines) => {
      lines[1].row_number = 2;
    }),
  });
});

test('AC-IMP-02-03 one lost row serves as the batch first line and an earlier waybill at once', () => {
  // Row 1 declares the totals and is waybill A; row 2 repeats A with other declared totals, so it
  // carries BATCH_TOTAL_INCONSISTENT and DUPLICATE_WAYBILL. Losing row 1 is explained by one row.
  const csv = [HEADER, line('A'), line('A', '1,0'), line('C')].join('\n');
  const s = stage(csv, (l) => l.row_number !== 1);
  assert.deepEqual(
    (s.lines[0].issues as Issue[]).map((i) => i.code),
    ['BATCH_TOTAL_INCONSISTENT', 'DUPLICATE_WAYBILL']
  );
  assert.ok(lost(s));
  // Two such lines need two lost rows: with one lost, 500.
  failsClosed(s, {
    'C flagged as a duplicate as well': flagDuplicate(1),
  });
});

test('AC-IMP-02-04 a batch order the lost rows cannot produce fails closed (round 9 finding)', () => {
  // The writer records batches in first-occurrence order. STAGED, three declared lines, one
  // warning, zero totals, batches [A, B] (A two lines, B one). Rows 2 (B) and 3 (A, a duplicate)
  // stored: the lost row 1 is the first A, so [A, B] is what the writer recorded (D3, 200).
  const csv = [HEADER, line('W').replace(',B1,', ',A,'), line('X').replace(',B1,', ',B,')];
  const base = stage(
    [...csv, line('W').replace(',B1,', ',A,')].join('\n'),
    (l) => l.row_number > 1
  );
  assert.equal(base.header.status, 'STAGED');
  assert.deepEqual(
    (base.header.batches as Array<{ batch_ref: string }>).map((b) => b.batch_ref),
    ['A', 'B']
  );
  assert.ok(lost(base));
  failsClosed(base, {
    // Exact repro: B stored at row 1, A's duplicate at row 3, row 2 lost. Whatever row 2 was, B
    // occurs first, so the writer would have recorded [B, A].
    'B moved to row 1, the lost row 2 after it': rows((lines) => {
      lines[0].row_number = 1;
    }),
  });
});

const SEEDS = Number(process.env.IMP02_SEEDS ?? 300);

test('AC-IMP-02-03/04 lost subsets read as D3; duplicate flags beyond the lost rows are 500 (property)', () => {
  let flaggedBeyond = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const next = rng(seed * 104_729);
    const out = validateStatement(randomFile(next, seed));
    // Any subset of lines lost, the first line of each batch included, stays D3.
    const kept = new Set(out.lines.filter(() => next() < 0.5));
    if (kept.size === out.lines.length || !kept.size) continue;
    const s = stageOutput(out, (l) => kept.has(l));
    assert.ok(lost(s), `seed ${seed}: a lost subset is D3`);
    // Every first stored occurrence of a waybill in one batch flagged as a duplicate: each needs
    // its own earlier lost row of that batch, so more of them than lost rows is a 500.
    const recs = s.header.batches as Array<{ batch_ref: string; line_count: number }>;
    for (const r of recs) {
      const own = s.lines.filter((l) => l.batch_ref === r.batch_ref);
      const first = new Map<string, number>();
      own.forEach((l, i) => {
        if (typeof l.waybill === 'string' && !first.has(l.waybill)) first.set(l.waybill, i);
      });
      if (first.size <= r.line_count - own.length) continue;
      const x = structuredClone(s);
      const mine = x.lines.filter((l) => l.batch_ref === r.batch_ref);
      for (const i of first.values()) {
        const l = mine[i];
        const list = (l.issues ?? []) as Issue[];
        if (list.some((d) => d.code === DUP.code)) continue;
        l.issues = [...list, DUP];
        if (l.status === 'VALID') {
          l.status = 'WARNING';
          x.header.warning_line_count += 1;
        }
      }
      assert.throws(
        () => report({ ...x, ...stageStored(x.header, x.lines) }),
        StoredValidationError,
        `seed ${seed} batch ${r.batch_ref}: ${first.size} duplicates, fewer lost rows`
      );
      flaggedBeyond += 1;
    }
  }
  assert.ok(flaggedBeyond > SEEDS / 4, `only ${flaggedBeyond} batches flagged beyond their loss`);
});

// Round 11 (round 10 findings): the writer's row numbers are INT4 (schema.prisma `row_number Int`,
// the only fixed bound: blank records do not count toward the parser's 50 000 records), and a
// row the replay proves to be a lost data line is not a skipped blank record.
const MAX_ROW = 2 ** 31 - 1;
const lineOf = (ref: string, waybill: string) =>
  `${waybill},,${ref},2026-11-30,0,0,0,0,0,0,0,500,0,0`;
const moveRows = (s: Staged, to: (row: number) => number) => {
  const x = structuredClone(s);
  for (const l of x.lines) l.row_number = to(l.row_number as number);
  return stageStored(x.header, x.lines);
};

test('AC-IMP-02-04 a lost row past the INT4 row limit is no explanation: 500 (round 10 finding 1)', () => {
  // Batches [A, B], one line each, all amounts zero; only A's line is stored, at row 2^31 - 1.
  const base = stage(
    [HEADER, lineOf('A', 'X'), lineOf('B', 'Y')].join('\n'),
    (l) => l.row_number === 1
  );
  assert.ok(lost(base), 'A at row 1 with B lost reads as D3');
  const atLimit = moveRows(base, () => MAX_ROW);
  assert.throws(() => report(atLimit), StoredValidationError);
  // One row below the limit leaves row 2^31 - 1 for B: still D3.
  assert.ok(lost(moveRows(base, () => MAX_ROW - 1)));
});

test('AC-IMP-02-03 a proven lost data row is not a skipped blank record (round 10 finding 2)', () => {
  // Batches [A, B]; A's W line (row 1) lost; B at row 2; A's duplicate W at row 3.
  const s = stage(
    [HEADER, lineOf('A', 'W'), lineOf('B', 'Y'), lineOf('A', 'W')].join('\n'),
    (l) => l.row_number !== 1
  );
  const r = report(s);
  assert.ok(r.blocking_reasons.includes('LINES_UNACCOUNTED'));
  assert.equal(r.lines.blank_rows_skipped, 0);
  // A real blank record in front of the same file is still reported.
  const blank = stage(
    [HEADER, '', lineOf('A', 'W'), lineOf('B', 'Y'), lineOf('A', 'W')].join('\n'),
    (l) => l.row_number !== 2
  );
  assert.equal(report(blank).lines.blank_rows_skipped, 1);
});
