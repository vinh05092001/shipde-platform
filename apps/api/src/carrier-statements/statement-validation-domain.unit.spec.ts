import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateStatement } from './statement-lines';
import {
  failsClosed,
  HEADER,
  L1,
  L2,
  ONE,
  report,
  type Staged,
  stage,
} from './statement-validation-fixture.test';

// FEAT-IMP-02 D6 round 5: every stored string and number the report reads is held to the exact
// domain the FEAT-IMP-04 writer (`statement-lines.ts`, `imports.parser.ts`) can produce.

const COLUMNS = HEADER.split(',');
type Batch = Record<string, unknown>;
const records = (x: Staged) => x.header.batches as Batch[];

/** One template v1 line from L1 with some cells replaced. */
function line(cells: Record<string, string>, extra = '') {
  const base = L1.split(',');
  return COLUMNS.map((c, i) => cells[c] ?? base[i]).join(',') + extra;
}

test('AC-IMP-02-04 a malformed stored batch reference fails closed (round 5 finding)', () => {
  // The reported case: a STAGED one-line import with `bad ref` on both the line and the batch.
  const s = stage([HEADER, ONE].join('\r\n'));
  const both = (ref: string) => (x: Staged) => {
    records(x)[0].batch_ref = ref;
    x.lineBatches[0].batch_ref = ref;
  };
  failsClosed(s, {
    "'bad ref' on the line and the batch": both('bad ref'),
    "'bad ref' on the batch record only": (x) => (records(x)[0].batch_ref = 'bad ref'),
    "'bad ref' on the line only": (x) => (x.lineBatches[0].batch_ref = 'bad ref'),
    '65 characters': both(`B${'1'.repeat(64)}`),
    'leading punctuation': both('-B1'),
    'control character': both('B\u00011'),
    'non-ASCII letter': both('BÁ'),
  });
});

test('AC-IMP-02-04 a stored count beyond what the importer can write fails closed', () => {
  const s = stage([HEADER, L1, L2].join('\r\n'));
  failsClosed(s, {
    // imports.parser.ts:3 — at most 50 000 records including the header: 49 999 lines.
    'header line_count 50 000': (x) => (x.header.line_count = 50_000),
    'stored lines 50 000': (x) => {
      x.tally.stored = 50_000;
      x.tally.max_row = 50_000;
    },
    'per-batch line_count 50 000': (x) => (x.lineBatches[0].line_count = 50_000),
    // schema.prisma: revision and row_number are INT4 columns.
    'revision above INT4': (x) => (x.header.revision = 2 ** 31),
    'row number above INT4': (x) => (x.tally.max_row = 2 ** 31),
  });
});

test('AC-IMP-02-04 stored batch totals the importer cannot produce fail closed', () => {
  const s = stage([HEADER, ONE].join('\r\n'));
  // statement-lines.ts:29 — a line amount is at most 10 digits; a fee total is six of them.
  failsClosed(s, {
    'COD total above line_count x 9 999 999 999': (x) => {
      records(x)[0].cod_total_vnd = 10_000_000_000;
      records(x)[0].declared_cod_total_vnd = 10_000_000_000;
    },
    'fee total above line_count x 6 x 9 999 999 999': (x) => {
      records(x)[0].fee_total_vnd = 59_999_999_995;
      records(x)[0].declared_fee_total_vnd = 59_999_999_995;
    },
  });
});

test('AC-IMP-02-04 a MISMATCH batch whose totals match fails closed', () => {
  // statement-lines.ts:211 — MISMATCH is set only when the totals differ from the declared ones.
  const mismatch = stage([HEADER, L1].join('\r\n'));
  failsClosed(mismatch, {
    'MISMATCH with totals equal to the declared ones': (x) => {
      records(x)[0].declared_fee_total_vnd = records(x)[0].fee_total_vnd;
    },
  });
});

test('AC-IMP-02-04 an issue group the importer cannot write fails closed', () => {
  const s = stage([HEADER, line({ cod_vnd: 'x' }), L2].join('\r\n'));
  const amount = (x: Staged) => x.groups.find((g) => g.field === 'cod_vnd') as Staged['groups'][0];
  failsClosed(s, {
    'amount code on the date column': (x) => (amount(x).field = 'reported_on'),
    'amount code on the row structure': (x) => (amount(x).field = 'row_structure'),
    'weight code on an amount column': (x) => (amount(x).code = 'INVALID_WEIGHT'),
    'REQUIRED on the optional weight': (x) => {
      Object.assign(amount(x), { field: 'charged_weight_g', code: 'REQUIRED' });
    },
    'DATA_INCOMPLETE on the waybill': (x) => {
      Object.assign(amount(x), { severity: 'WARNING', field: 'waybill', code: 'DATA_INCOMPLETE' });
    },
    // statement-lines.ts:82-141, 186, 199 — each column is read once per line: one issue per line and code.
    'two issues on one line': (x) => (amount(x).issue_count = 2),
    'more lines than carry a blocking issue': (x) => {
      Object.assign(amount(x), { issue_count: 2, line_count: 2, first_rows: [1, 2] });
    },
  });
});

test('AC-IMP-02-04 values at every writer bound still read (no false 500)', () => {
  const max = '9999999999';
  const fees = Object.fromEntries(COLUMNS.filter((c) => c.startsWith('fee_')).map((c) => [c, max]));
  const ref = `A${'9._/-zZ'.repeat(9)}`;
  assert.equal(ref.length, 64);
  const top = { ...fees, batch_ref: ref, cod_vnd: max, charged_weight_g: '9999999' };
  const totals = { batch_total_cod_vnd: '19999999998', batch_total_fee_vnd: '119999999988' };
  const csv = [
    HEADER,
    line({ ...top, ...totals, waybill: `W${'1'.repeat(63)}` }),
    line({ ...top, ...totals, waybill: 'W2' }),
    line({ batch_ref: 'Z', cod_vnd: '0', batch_total_cod_vnd: '0', batch_total_fee_vnd: '28600' }),
  ];
  const s = stage(csv.join('\r\n'));
  s.header.revision = 2 ** 31 - 1;
  const r = report(s);
  assert.equal(r.status, 'STAGED');
  assert.equal(r.promotable, true);
  assert.equal(r.lines.accounted, true);
  // A declared total may be any safe integer (statement-lines.ts:31): MISMATCH, still read.
  const big = line({ batch_total_cod_vnd: String(Number.MAX_SAFE_INTEGER) });
  const m = report(stage([HEADER, big].join('\r\n')));
  assert.equal(m.status, 'BLOCKED');
  assert.ok(m.blocking_reasons.includes('BATCH_MISMATCH'));
  assert.equal(m.lines.accounted, true);
});

test('AC-IMP-02-04 the largest file the importer accepts still reads (49 999 lines)', () => {
  const zero = { cod_vnd: '0', batch_total_cod_vnd: '0', batch_total_fee_vnd: '0' };
  const base = line({
    ...zero,
    ...Object.fromEntries(COLUMNS.filter((c) => c.startsWith('fee_')).map((c) => [c, '0'])),
  });
  const rows = (n: number) => Array.from({ length: n }, (_, i) => base.replace('GH123', `W${i}`));
  const r = report(stage([HEADER, ...rows(49_999)].join('\n')));
  assert.equal(r.lines.declared, 49_999);
  assert.equal(r.promotable, true);
  assert.throws(() => validateStatement([HEADER, ...rows(50_000)].join('\n')));
});

test('AC-IMP-02-04 every (field, code) pair the importer writes still reads (no false 500)', () => {
  const amounts = COLUMNS.filter((c) => c.endsWith('_vnd'));
  const lines = [
    L1,
    ...['waybill', 'batch_ref', 'reported_on', ...amounts].map((c) => line({ [c]: '' })),
    line({ waybill: 'G H' }),
    line({ batch_ref: 'b r' }),
    line({ source_order_id: 'x'.repeat(129) }),
    line({ reported_on: '2026-02-30' }),
    ...amounts.map((c) => line({ [c]: '1.5' })),
    line({ charged_weight_g: '5kg' }),
    line({ charged_weight_g: '' }),
    line({}, ',extra'),
    line({ batch_total_cod_vnd: '1', batch_total_fee_vnd: '1' }),
    L1,
  ];
  const r = report(stage([HEADER, ...lines].join('\r\n')));
  const pairs = new Set(r.issues.map((i) => `${i.field}:${i.code}`));
  const expected = [
    ...['waybill', 'batch_ref', 'reported_on', ...amounts].map((c) => `${c}:REQUIRED`),
    ...['waybill', 'batch_ref', 'source_order_id'].map((c) => `${c}:INVALID_FORMAT`),
    'reported_on:INVALID_DATE',
    ...amounts.map((c) => `${c}:INVALID_AMOUNT`),
    'charged_weight_g:INVALID_WEIGHT',
    'charged_weight_g:DATA_INCOMPLETE',
    'row_structure:EXTRA_COLUMNS',
    'batch_total_cod_vnd:BATCH_TOTAL_INCONSISTENT',
    'batch_total_fee_vnd:BATCH_TOTAL_INCONSISTENT',
    'waybill:DUPLICATE_WAYBILL',
  ];
  for (const pair of expected) assert.ok(pairs.has(pair), pair);
  assert.equal(pairs.size, expected.length);
  assert.equal(r.lines.accounted, true);
});
