import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateStatement } from './statement-lines';
import { type StoredLineRow, StoredValidationError } from './statement-validation';
import {
  failsClosed,
  HEADER,
  headerOf,
  L1,
  L2,
  ONE,
  randomFile,
  report,
  rng,
  type Staged,
  type StoredHeader,
  stage,
  stageOutput,
  stageStored,
  storedRow,
} from './statement-validation-fixture.test';
import { replayedLines, replayInput } from './statement-validation-replay';

// FEAT-IMP-02 D6 round 8: every coupling the writer creates between a stored value and a stored
// issue (D6 coupling table) holds in both directions, else 500; only lost lines are D3.

type Batch = Record<string, unknown>;
type Issue = { field: string; code: string; severity: string };
const records = (x: Staged) => x.header.batches as Batch[];
/** Changes stored rows (or the header) and re-reads every SQL result from them. */
const rows = (fn: (lines: StoredLineRow[], h: StoredHeader) => void) => (x: Staged) => {
  fn(x.lines, x.header);
  Object.assign(x, stageStored(x.header, x.lines));
};
const issues = (l: StoredLineRow) => (l.issues ?? []) as Issue[];
const drop = (field: string, code: string, at = 0) =>
  rows((lines) => {
    const kept = issues(lines[at]).filter((i) => !(i.field === field && i.code === code));
    lines[at].issues = kept.length ? kept : null;
  });
const add = (field: string, code: string, severity = 'BLOCKING', at = 0) =>
  rows((lines) => {
    lines[at].issues = [...issues(lines[at]), { field, code, severity }];
  });
const set = (column: keyof StoredLineRow, value: unknown, at = 0) =>
  rows((lines) => {
    lines[at][column] = value;
  });

test('AC-IMP-02-04 a null declared total without its issue on the first line fails closed (round 7 finding)', () => {
  // The reported case: one BLOCKED line whose only issue is REQUIRED on waybill, a non-null
  // declared COD total and an UNVERIFIABLE batch; only `declared_cod_total_vnd` becomes null.
  const s = stage([HEADER, ONE.replace('GH123', '')].join('\r\n'));
  assert.deepEqual(
    s.groups.map((g) => [g.field, g.code]),
    [['waybill', 'REQUIRED']]
  );
  assert.equal(records(s)[0].control_status, 'UNVERIFIABLE');
  assert.deepEqual(report(s).blocking_reasons, ['LINE_ERRORS', 'BATCH_UNVERIFIABLE']);
  failsClosed(s, {
    'declared COD null, REQUIRED only on waybill (exact repro)': (x) => {
      records(x)[0].declared_cod_total_vnd = null;
    },
    'declared fee null, REQUIRED only on waybill': (x) => {
      records(x)[0].declared_fee_total_vnd = null;
    },
  });
  // The other direction: the first line's declared-total issue without a null declared total.
  failsClosed(s, {
    'REQUIRED on batch_total_cod_vnd, declared COD kept': add('batch_total_cod_vnd', 'REQUIRED'),
  });
  // What the writer really stores for a blank declared COD total reads.
  const blank = stage([HEADER, ONE.replace('150000,28600', ',28600')].join('\r\n'));
  assert.equal(records(blank)[0].declared_cod_total_vnd, null);
  failsClosed(blank, {
    'its REQUIRED issue removed': drop('batch_total_cod_vnd', 'REQUIRED'),
  });
});

test('AC-IMP-02-04 every value-issue coupling of the D6 table fails closed in both directions', () => {
  const s = stage([HEADER, ONE].join('\r\n'));
  failsClosed(s, {
    'waybill NULL without its issue': set('waybill', null),
    'REQUIRED on waybill with the waybill kept': add('waybill', 'REQUIRED'),
    'waybill not upper case': set('waybill', 'gh123'),
    'batch_ref NULL without its issue': set('batch_ref', null),
    'reported_on NULL without its issue': set('reported_on', null),
    'INVALID_DATE with the date kept': add('reported_on', 'INVALID_DATE'),
    'cod_vnd NULL without its issue': set('cod_vnd', null),
    'fee total not the fee sum': set('fee_total_vnd', '1'),
    'weight NULL without DATA_INCOMPLETE or INVALID_WEIGHT': set('charged_weight_g', null),
    'DATA_INCOMPLETE with the weight kept': add('charged_weight_g', 'DATA_INCOMPLETE', 'WARNING'),
    'INVALID_FORMAT on source_order_id with the id kept': add('source_order_id', 'INVALID_FORMAT'),
    'source_order_id with surrounding space': set('source_order_id', ' SO-1'),
    'EXTRA_COLUMNS on a stored line, MATCHED kept': add('row_structure', 'EXTRA_COLUMNS'),
    'BATCH_TOTAL_INCONSISTENT on the first line': add(
      'batch_total_fee_vnd',
      'BATCH_TOTAL_INCONSISTENT'
    ),
    'DUPLICATE_WAYBILL on the first line': add('waybill', 'DUPLICATE_WAYBILL', 'WARNING'),
    'an issue with an extra key': rows(([l]) => {
      l.issues = [{ field: 'x', code: 'y', severity: 'WARNING', value: 1 }];
    }),
  });
  // Two lines of one batch: the duplicate and the later declared-total couplings.
  const two = stage([HEADER, L1, L2.replace('GH124', 'GH123')].join('\r\n'));
  assert.deepEqual(
    two.groups.map((g) => g.code),
    ['DUPLICATE_WAYBILL']
  );
  failsClosed(two, {
    'DUPLICATE_WAYBILL removed from the repeated waybill': drop('waybill', 'DUPLICATE_WAYBILL', 1),
    'the repeated waybill changed, DUPLICATE_WAYBILL kept': set('waybill', 'GH999', 1),
    'BATCH_TOTAL_INCONSISTENT on a later line, status kept': add(
      'batch_total_cod_vnd',
      'BATCH_TOTAL_INCONSISTENT',
      'BLOCKING',
      1
    ),
    'an issue repeated': rows((lines) => {
      lines[1].issues = [...issues(lines[1]), ...issues(lines[1])];
    }),
  });
  // What the writer stores with extra cells reads (the issue alone, the raw payload is not read).
  assert.doesNotThrow(() => report(stage([HEADER, `${ONE},x`].join('\r\n'))));
});

test('AC-IMP-02-03 a lost line reads as D3 only when losing lines from a writer output explains it', () => {
  const csv = [HEADER, L1, L2, L1.replace('GH123', '')].join('\r\n');
  // Row 2 lost: B1 is short of a line. Row 3 (an ERROR line, no waybill) lost: also explained.
  for (const gone of [1, 2, 3]) {
    const r = report(stage(csv, (l) => l.row_number !== gone));
    assert.deepEqual(r.blocking_reasons.at(-1), 'LINES_UNACCOUNTED', `row ${gone} lost`);
  }
  const lost = stage(csv, (l) => l.row_number !== 3);
  failsClosed(lost, {
    'more lines stored than declared': rows((_, h) => {
      h.line_count = 1;
    }),
    'a declared line no lost status explains': rows((_, h) => {
      h.error_line_count = 0;
      h.status = 'BLOCKED';
    }),
    'a stored sum above its batch total': set('cod_vnd', '9999999999'),
  });
  // A STAGED import cannot lose an ERROR line: one more declared line is a 500, not D3.
  failsClosed(stage([HEADER, ONE].join('\r\n')), {
    'a declared line that is not stored': rows((_, h) => {
      h.line_count += 1;
    }),
  });
});

const POOL: Issue[] = [
  ...['waybill', 'batch_ref', 'reported_on', 'cod_vnd', 'fee_vat_vnd', 'batch_total_cod_vnd'].map(
    (field) => ({ field, code: 'REQUIRED', severity: 'BLOCKING' })
  ),
  { field: 'waybill', code: 'INVALID_FORMAT', severity: 'BLOCKING' },
  { field: 'source_order_id', code: 'INVALID_FORMAT', severity: 'BLOCKING' },
  { field: 'reported_on', code: 'INVALID_DATE', severity: 'BLOCKING' },
  { field: 'fee_base_vnd', code: 'INVALID_AMOUNT', severity: 'BLOCKING' },
  { field: 'batch_total_fee_vnd', code: 'INVALID_AMOUNT', severity: 'BLOCKING' },
  { field: 'charged_weight_g', code: 'INVALID_WEIGHT', severity: 'BLOCKING' },
  { field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' },
  { field: 'row_structure', code: 'EXTRA_COLUMNS', severity: 'BLOCKING' },
  { field: 'batch_total_cod_vnd', code: 'BATCH_TOTAL_INCONSISTENT', severity: 'BLOCKING' },
  { field: 'waybill', code: 'DUPLICATE_WAYBILL', severity: 'WARNING' },
];
type State = { header: StoredHeader; lines: StoredLineRow[] };
/** 300 files x 25 mutations by default; IMP02_SEEDS widens a local sweep. */
const SEEDS = Number(process.env.IMP02_SEEDS ?? 300);

/** Changes exactly one stored field of a real writer output; returns its name. */
function mutate(st: State, next: () => number): string {
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)];
  const plus = (v: unknown, d: number) => (v === null ? '0' : String(Number(v) + d));
  const recs = st.header.batches as Batch[];
  if (next() < 0.3) {
    const h = st.header as unknown as Record<string, unknown>;
    const f = pick(['status', 'line_count', 'error_line_count', 'warning_line_count', 'batch']);
    if (f === 'status') h.status = h.status === 'STAGED' ? 'BLOCKED' : 'STAGED';
    else if (f !== 'batch' || !recs.length) h.line_count = (h.line_count as number) + pick([1, -1]);
    else {
      const r = pick(recs);
      const k = pick(Object.keys(r));
      const v = r[k];
      if (k === 'batch_ref') r[k] = pick(['Z9', 'b r', ...recs.map((x) => x.batch_ref)]);
      else if (k === 'control_status') r[k] = pick(['MATCHED', 'MISMATCH', 'UNVERIFIABLE']);
      else if (k.startsWith('declared'))
        r[k] = pick([null, 0, Number(plus(v, 1)), r.cod_total_vnd]);
      else r[k] = Number(plus(v, pick([1, -1])));
      return `batch.${k}`;
    }
    return `header.${f}`;
  }
  const l = pick(st.lines);
  const col = pick(Object.keys(l)) as keyof StoredLineRow;
  const v = l[col];
  const other = pick(st.lines)[col];
  const list = issues(l);
  const choices: Record<string, unknown[]> = {
    row_number: [plus(v, 1), plus(v, -1), other].map(Number),
    status: ['VALID', 'WARNING', 'ERROR'],
    waybill: [null, 'NEW-1', typeof v === 'string' ? v.toLowerCase() : 'x', other],
    source_order_id: [null, 'SO-9', ' SO-9', 'x'.repeat(129)],
    batch_ref: [null, 'NEWREF', other],
    reported_on: [null, '2026-12-01', '2026-02-30'],
    charged_weight_g: [null, 0, Number(plus(v, 1))],
    issues: [
      null,
      [],
      [...list, pick(POOL)],
      [pick(POOL), ...list],
      list.slice(1),
      [...list].reverse(),
      list.map((i) => ({ ...i, severity: i.severity === 'BLOCKING' ? 'WARNING' : 'BLOCKING' })),
    ],
  };
  l[col] = pick(choices[col] ?? [null, '0', plus(v, 1), '-1', '10000000000']);
  if (Array.isArray(l[col]) && col === 'issues' && !(l[col] as unknown[]).length && next() < 0.5) {
    l[col] = null;
  }
  return `line.${col}`;
}

/** The state is a real writer output: the writer's output for an input built from it equals it. */
function writerOutput(st: State): boolean {
  try {
    const lines = replayedLines(st.lines);
    const recs = st.header.batches as Array<{ batch_ref: string }>;
    const byRef = new Map(recs.map((r) => [r.batch_ref, r]));
    const { csv } = replayInput(lines, byRef as never, new Set(), true);
    const w = validateStatement(csv);
    const sort = (xs: StoredLineRow[]) =>
      [...xs].sort((a, b) => (a.row_number as number) - (b.row_number as number));
    assert.deepStrictEqual(
      { header: headerOf(w), lines: w.lines.map(storedRow) },
      { header: st.header, lines: sort(st.lines) }
    );
    return true;
  } catch {
    return false;
  }
}

test('AC-IMP-02-04 a single stored field changed in a real writer output is a writer output or 500 (property)', () => {
  const seen: Record<string, { output: number; failed: number }> = {};
  let lost = 0;
  for (let seed = 1; seed <= SEEDS; seed++) {
    const next = rng(seed * 7919);
    const out = validateStatement(randomFile(next, seed));
    const base: State = { header: headerOf(out), lines: out.lines.map(storedRow) };
    for (let m = 0; m < 25; m++) {
      const st = structuredClone(base);
      const name = mutate(st, next);
      const kind = (seen[name] ??= { output: 0, failed: 0 });
      let accepted: boolean;
      try {
        const r = report(stageStored(st.header, st.lines));
        assert.equal(r.lines.accounted, true, `seed ${seed} ${name}: no D3 for one field`);
        accepted = true;
      } catch (e) {
        if (e instanceof assert.AssertionError) throw e;
        assert.ok(e instanceof StoredValidationError, `seed ${seed} ${name}: ${e}`);
        accepted = false;
      }
      // Accepted exactly when it is a writer output (no false 200, no false 500).
      assert.equal(accepted, writerOutput(st), `seed ${seed} ${name}`);
      kind[accepted ? 'output' : 'failed'] += 1;
    }
    // Genuine loss of any subset of lines stays D3 (200 LINES_UNACCOUNTED), never a false 500.
    const kept = new Set(out.lines.filter(() => next() < 0.6));
    if (kept.size < out.lines.length) {
      const r = report(stageOutput(out, (l) => kept.has(l)));
      assert.ok(r.blocking_reasons.includes('LINES_UNACCOUNTED'), `seed ${seed} lost lines`);
      lost += 1;
    }
  }
  assert.ok(lost > SEEDS / 2, `only ${lost} files lost lines`);
  for (const [name, n] of Object.entries(seen)) assert.ok(n.failed > 0, `${name} never failed`);
  const outputs = Object.values(seen).reduce((s, n) => s + n.output, 0);
  assert.ok(outputs > 100, `only ${outputs} mutations were writer outputs`);
});
