import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isDeepStrictEqual } from 'node:util';
import { validateStatement } from './statement-lines';
import type { StoredLineRow } from './statement-validation';
import {
  HEADER,
  rng,
  type Staged,
  stageOutput,
  stageStored,
} from './statement-validation-fixture.test';
import {
  MAX_MISSING,
  MAX_ROW,
  oracle,
  type Rec,
  validator,
  validatorReport,
} from './statement-validation-oracle.test';
import {
  expectedReport,
  MUTATIONS,
  type State,
  settle,
  tinyFile,
} from './statement-validation-oracle-cases.test';

// FEAT-IMP-02 D3/D6 round 10: the validator against a brute-force oracle on tiny imports
// (statement-validation-oracle.test.ts: the real writer asked whether ANY input whose lines
// include the stored ones reproduces the stored import exactly). The validator must read (200)
// exactly those imports and fail closed (500) on every other one. Round 11: for every import it
// reads, its whole report must equal the one the oracle derives (every counter, the reasons, the
// issue groups and `blank_rows_skipped`), and every case is also run with its rows moved up to the
// writer's last legal row number (2^31 - 1, boundary mode), where lost rows cannot lie above it.
const CASES = Number(process.env.IMP02_ORACLE_CASES ?? 1000);

test('AC-IMP-02-03/04 the validator reads exactly the stored imports some writer input reproduces (exhaustive oracle)', () => {
  const tally = {
    cases: 0,
    read: 0,
    failed: 0,
    lossCases: 0,
    boundary: 0,
    boundaryRead: 0,
    boundaryFailed: 0,
    blankReported: 0,
    statusDiffs: 0,
    reportDiffs: 0,
  };
  const disagreements: string[] = [];
  const check = (s: Staged, what: string, boundary: boolean) => {
    const found = oracle(s.header, s.lines);
    const expected = found && expectedReport(s.header, s.lines, found.blank);
    const actual = validatorReport(s);
    tally.cases += 1;
    tally[expected ? 'read' : 'failed'] += 1;
    if (boundary) {
      tally.boundary += 1;
      tally[expected ? 'boundaryRead' : 'boundaryFailed'] += 1;
    }
    if (s.lines.length < s.header.line_count && expected) tally.lossCases += 1;
    if (expected && expected.lines.blank_rows_skipped > 0) tally.blankReported += 1;
    if (!expected !== !actual) {
      tally.statusDiffs += 1;
      disagreements.push(
        `${what}: oracle ${expected ? 200 : 500}, validator ${actual ? 200 : 500}`
      );
    } else if (expected && !isDeepStrictEqual(actual, expected)) {
      tally.reportDiffs += 1;
      disagreements.push(
        `${what}: reports differ, oracle ${JSON.stringify(expected)}, validator ${JSON.stringify(actual)}`
      );
    }
  };
  // Boundary mode: the same stored rows moved up so the highest sits `gap` below the last legal row.
  const atLimit = (s: Staged, gap: number) => {
    const x = structuredClone({ header: s.header, lines: s.lines });
    const top = Math.max(0, ...x.lines.map((l) => l.row_number as number));
    for (const l of x.lines) l.row_number = (l.row_number as number) + MAX_ROW - gap - top;
    return stageStored(x.header, x.lines);
  };
  const compare = (s: Staged, what: string, seed: number) => {
    const missing = s.header.line_count - s.lines.length;
    if (missing < 0 || missing > MAX_MISSING || !s.lines.length) return;
    check(s, what, false);
    const gap = seed % (MAX_MISSING + 1);
    check(atLimit(s, gap), `${what} at the row limit - ${gap}`, true);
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
    compare(base, `seed ${seed} as written`, seed);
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
      compare(stageStored(x.header, x.lines), `seed ${seed} mutation ${k} [${applied}]`, seed + k);
    }
  }
  console.log(`IMP02 oracle: ${JSON.stringify(tally)}, ${disagreements.length} disagreements`);
  assert.deepEqual(disagreements.slice(0, 20), [], 'the validator and the oracle disagree');
  assert.ok(tally.read > CASES && tally.failed > CASES / 2 && tally.lossCases > CASES / 3);
  // Boundary mode reads and fails closed both, and some reports carry skipped blank records.
  assert.ok(tally.boundaryRead > CASES / 2 && tally.boundaryFailed > CASES / 2);
  assert.ok(tally.blankReported > CASES / 10);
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
    assert.equal(oracle(x.header, x.lines) !== null, c.expected, `${c.name}: oracle`);
    assert.equal(validator(staged), c.expected, `${c.name}: validator`);
  }
});
