import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateStatement } from './statement-lines';
import type { StoredLineRow } from './statement-validation';
import {
  HEADER,
  rng,
  type Staged,
  type StoredHeader,
  stageOutput,
  stageStored,
} from './statement-validation-fixture.test';
import {
  COLUMNS,
  has,
  type Issue,
  issuesOf,
  MAX_MISSING,
  oracle,
  type Rec,
  validator,
} from './statement-validation-oracle.test';

// FEAT-IMP-02 D3/D6 round 10: the validator against a brute-force oracle on tiny imports
// (statement-validation-oracle.test.ts: the real writer asked whether ANY input whose lines
// include the stored ones reproduces the stored import exactly). The validator must read (200)
// exactly those imports and fail closed (500) on every other one.
const ROWS = Number(process.env.IMP02_ORACLE_ROWS ?? 6);

/** A tiny template v1 file: 1-ROWS (6) lines, 1-3 batches, 2 waybills, amounts 0/1, varied issues. */
function tinyFile(next: () => number) {
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)];
  const refs = ['A', 'B', 'C'].slice(0, 1 + Math.floor(next() * 3));
  const declared = new Map(refs.map((r) => [r, [pick(['0', '1', '2', '']), pick(['0', '1', ''])]]));
  const out = [HEADER];
  const n = 1 + Math.floor(next() * ROWS);
  for (let i = 0; i < n; i++) {
    if (next() < 0.1) out.push('');
    const ref = next() < 0.07 ? '' : pick(refs);
    const [dc, df] = declared.get(ref) ?? ['0', '0'];
    const c: Record<string, string> = Object.fromEntries(COLUMNS.map((k) => [k, '0']));
    Object.assign(c, {
      waybill: pick(['W1', 'W2', 'W1', 'W2', 'w1', '']),
      source_order_id: '',
      batch_ref: ref,
      reported_on: '2026-11-30',
      cod_vnd: pick(['0', '1', '1', '']),
      fee_base_vnd: pick(['0', '1']),
      charged_weight_g: next() < 0.8 ? '500' : pick(['', 'x']),
      batch_total_cod_vnd: next() < 0.15 ? pick(['0', '1', '']) : dc,
      batch_total_fee_vnd: next() < 0.1 ? pick(['0', '1', '']) : df,
    });
    out.push(COLUMNS.map((k) => c[k]).join(','));
  }
  return out.join('\n');
}

const writerStatus = (l: StoredLineRow) => {
  const list = issuesOf(l);
  return list.some((i) => i.severity === 'BLOCKING') ? 'ERROR' : list.length ? 'WARNING' : 'VALID';
};
const DUP: Issue = { field: 'waybill', code: 'DUPLICATE_WAYBILL', severity: 'WARNING' };
const INCONSISTENT: Issue = {
  field: 'batch_total_cod_vnd',
  code: 'BATCH_TOTAL_INCONSISTENT',
  severity: 'BLOCKING',
};

type State = { header: StoredHeader; lines: StoredLineRow[] };
/** Stored-state mutations: each keeps the stored values in their domains where it can. */
const MUTATIONS: Array<(x: State, next: () => number) => void> = [
  (x) => {
    const r = x.header.batches as Rec[];
    if (r.length > 1) r.push(r.shift() as Rec);
  },
  (x, next) => {
    const l = x.lines[Math.floor(next() * x.lines.length)];
    const used = new Set(x.lines.map((y) => y.row_number));
    const options = Array.from({ length: 8 }, (_, i) => i + 1).filter((r) => !used.has(r));
    if (l && options.length) l.row_number = options[Math.floor(next() * options.length)];
  },
  (x, next) => {
    const a = x.lines[Math.floor(next() * x.lines.length)];
    const b = x.lines[Math.floor(next() * x.lines.length)];
    if (a && b) [a.row_number, b.row_number] = [b.row_number, a.row_number];
  },
  (x, next) => {
    const l = x.lines[Math.floor(next() * x.lines.length)];
    if (!l || typeof l.waybill !== 'string' || typeof l.batch_ref !== 'string') return;
    const list = issuesOf(l).filter((i) => i.code !== DUP.code);
    l.issues = has(l, 'waybill', DUP.code) ? list : [...list, DUP];
  },
  (x, next) => {
    const l = x.lines[Math.floor(next() * x.lines.length)];
    if (!l || typeof l.batch_ref !== 'string') return;
    const list = issuesOf(l);
    const without = list.filter(
      (i) => !(i.code === INCONSISTENT.code && i.field === INCONSISTENT.field)
    );
    if (without.length < list.length) l.issues = without;
    else {
      const at = list.findIndex((i) => i.code === DUP.code);
      l.issues =
        at < 0 ? [...list, INCONSISTENT] : [...list.slice(0, at), INCONSISTENT, ...list.slice(at)];
    }
  },
  (x, next) => {
    const l = x.lines[Math.floor(next() * x.lines.length)];
    const r = x.header.batches as Rec[];
    if (!l || typeof l.batch_ref !== 'string' || r.length < 2) return;
    const from = r.find((b) => b.batch_ref === l.batch_ref);
    const to = r.find((b) => b.batch_ref !== l.batch_ref) as Rec;
    if (from) from.line_count -= 1;
    to.line_count += 1;
    l.batch_ref = to.batch_ref;
  },
  (x, next) => {
    const l = x.lines[Math.floor(next() * x.lines.length)];
    if (l && typeof l.waybill === 'string') l.waybill = l.waybill === 'W1' ? 'W2' : 'W1';
  },
  (x, next) => {
    const r = x.header.batches as Rec[];
    const b = r[Math.floor(next() * r.length)];
    if (b) {
      b.line_count += 1;
      x.header.line_count += 1;
    }
  },
  (x) => {
    x.header.line_count += 1;
    x.header.error_line_count += 1;
  },
];

/** Line statuses from their issues, header counts moved by the same amount, header status. */
function settle(x: State, before: { error: number; warning: number }) {
  for (const l of x.lines) {
    if (Array.isArray(l.issues) && !l.issues.length) l.issues = null;
    l.status = writerStatus(l);
  }
  const n = (s: string) => x.lines.filter((l) => l.status === s).length;
  x.header.error_line_count += n('ERROR') - before.error;
  x.header.warning_line_count += n('WARNING') - before.warning;
  const records = x.header.batches as Rec[];
  for (const r of records) {
    const blocking = x.lines.some((l) => l.batch_ref === r.batch_ref && l.status === 'ERROR');
    if (blocking) r.control_status = 'UNVERIFIABLE';
  }
  const clean =
    x.header.error_line_count === 0 && records.every((r) => r.control_status === 'MATCHED');
  x.header.status = clean ? 'STAGED' : 'BLOCKED';
}

const CASES = Number(process.env.IMP02_ORACLE_CASES ?? 1000);

test('AC-IMP-02-03/04 the validator reads exactly the stored imports some writer input reproduces (exhaustive oracle)', () => {
  const tally = { cases: 0, read: 0, failed: 0, lossCases: 0 };
  const disagreements: string[] = [];
  const compare = (s: Staged, what: string) => {
    const missing = s.header.line_count - s.lines.length;
    if (missing < 0 || missing > MAX_MISSING) return;
    const expected = oracle(s.header, s.lines);
    const actual = validator(s);
    tally.cases += 1;
    tally[expected ? 'read' : 'failed'] += 1;
    if (missing > 0 && expected) tally.lossCases += 1;
    if (expected !== actual) {
      disagreements.push(
        `${what}: oracle ${expected ? 200 : 500}, validator ${actual ? 200 : 500}`
      );
    }
  };
  for (let seed = 1; seed <= CASES; seed++) {
    const next = rng(seed * 7_919);
    const file = tinyFile(next);
    const out = validateStatement(file);
    const drop = new Set<number>();
    const lossy = Math.floor(next() * (MAX_MISSING + 1));
    for (let i = 0; i < lossy; i++) drop.add(Math.floor(next() * out.lines.length));
    if (drop.size === out.lines.length) drop.delete([...drop][0]);
    const base = stageOutput(out, (l) => !drop.has(out.lines.indexOf(l)));
    // A writer output with lines lost: the oracle must find it, and so must the validator.
    const genuine = oracle(base.header, base.lines);
    assert.ok(
      genuine,
      `seed ${seed}: the oracle misses a real writer output ${JSON.stringify(file)} drop ${[...drop]}`
    );
    compare(base, `seed ${seed} as written`);
    for (let k = 0; k < 3; k++) {
      const x: State = structuredClone({ header: base.header, lines: base.lines });
      const before = {
        error: x.lines.filter((l) => l.status === 'ERROR').length,
        warning: x.lines.filter((l) => l.status === 'WARNING').length,
      };
      const applied: number[] = [];
      for (let m = 0; m < 1 + Math.floor(next() * 2); m++) {
        const i = Math.floor(next() * MUTATIONS.length);
        MUTATIONS[i](x, next);
        applied.push(i);
      }
      settle(x, before);
      compare(stageStored(x.header, x.lines), `seed ${seed} mutation ${k} [${applied}]`);
    }
  }
  console.log(`IMP02 oracle: ${JSON.stringify(tally)}, ${disagreements.length} disagreements`);
  assert.deepEqual(disagreements.slice(0, 20), [], 'the validator and the oracle disagree');
  assert.ok(tally.read > CASES && tally.failed > CASES / 2 && tally.lossCases > CASES / 3);
});

test('AC-IMP-02-03/04 batch order: hand-built lost-row placements agree with the oracle', () => {
  // `rows` lists the input rows (null = blank record); the stored lines are those not in `lost`.
  const row = (ref: string, waybill: string) =>
    `${waybill},,${ref},2026-11-30,0,0,0,0,0,0,0,500,0,0`;
  const cases: Array<{
    name: string;
    rows: Array<string | null>;
    lost: number[];
    expected: boolean;
    edit?: (x: State) => void;
  }> = [
    {
      // Z's duplicate needs the one free row 2; A must not take it, it opens at its stored row 3.
      name: 'an earlier batch keeps the free row its duplicate needs',
      rows: [row('Z', 'X'), row('Z', 'W'), row('A', 'Y'), row('Z', 'W'), row('A', 'Y2')],
      lost: [2, 5],
      expected: true,
    },
    {
      // B's duplicate (row 6) needs a lost B row above A's first row: A must open at lost row 1.
      name: 'a batch opens at a lost row so the next batch fits before its stored rows',
      rows: [
        row('A', 'X1'),
        row('B', 'W'),
        row('A', 'X2'),
        row('A', 'X3'),
        row('B', 'Y'),
        row('B', 'W'),
      ],
      lost: [1, 2],
      expected: true,
    },
    {
      name: 'the same without a lost A line: B has no free row above A (500)',
      rows: [
        row('A', 'X1'),
        row('B', 'W'),
        row('A', 'X2'),
        row('A', 'X3'),
        row('B', 'Y'),
        row('B', 'W'),
      ],
      lost: [1, 2],
      expected: false,
      edit: (x) => {
        const a = (x.header.batches as Rec[])[0];
        a.line_count -= 1;
        x.header.line_count -= 1;
      },
    },
    {
      // A's first stored row 5 lies after B's row 4: its lost first row is also its duplicate's.
      name: 'one lost row opens a batch early and is its duplicate waybill',
      rows: [row('A', 'W'), null, null, row('B', 'Y'), row('A', 'X'), null, row('A', 'W')],
      lost: [1],
      expected: true,
    },
    {
      name: 'the same order with B moved to row 1: A cannot open before it (500)',
      rows: [row('A', 'W'), null, null, row('B', 'Y'), row('A', 'X'), null, row('A', 'W')],
      lost: [1],
      expected: false,
      edit: (x) => {
        const b = x.lines.find((l) => l.batch_ref === 'B') as StoredLineRow;
        b.row_number = 1;
      },
    },
  ];
  for (const c of cases) {
    const out = validateStatement([HEADER, ...c.rows.map((r) => r ?? '')].join('\n'));
    const s = stageOutput(out, (l) => !c.lost.includes(l.row_number));
    const x: State = structuredClone({ header: s.header, lines: s.lines });
    c.edit?.(x);
    const staged = stageStored(x.header, x.lines);
    assert.equal(oracle(x.header, x.lines), c.expected, `${c.name}: oracle`);
    assert.equal(validator(staged), c.expected, `${c.name}: validator`);
  }
});
