import assert from 'node:assert/strict';
import { test } from 'node:test';
import { type StatementLine, validateStatement } from './statement-lines';
import {
  declaredTotalMissing,
  writerControlStatus,
  writerImportStatus,
  writerLineStatus,
} from './statement-validation-derive';
import {
  failsClosed,
  HEADER,
  L1,
  L2,
  ONE,
  report,
  type Staged,
  stage,
  stageOutput,
} from './statement-validation-fixture.test';

// FEAT-IMP-02 D6 round 7: every derived value FEAT-IMP-04 stores (line status, batch control
// result and totals, import status) is re-derived with the writer's rules and must be equal.

type Batch = Record<string, unknown>;
const records = (x: Staged) => x.header.batches as Batch[];
const shape = (x: Staged, status: string) =>
  x.shapes.find((s) => s.status === status) as Staged['shapes'][number];

test('AC-IMP-02-04 a missing declared total stored as MISMATCH fails closed (round 6 finding)', () => {
  // The reported case: a BLOCKED import, one WARNING line (no weight), a matching reference and line
  // count, and a batch record with `declared_cod_total_vnd: null` and `control_status: MISMATCH`.
  // The writer records a missing declared total as a blocking REQUIRED issue: always UNVERIFIABLE.
  const s = stage([HEADER, ONE.replace(',500,', ',,')].join('\r\n'));
  assert.equal(report(s).promotable, true);
  failsClosed(s, {
    'declared COD null, MISMATCH (exact repro)': (x) => {
      x.header.status = 'BLOCKED';
      Object.assign(records(x)[0], { declared_cod_total_vnd: null, control_status: 'MISMATCH' });
    },
    'declared fee null, MISMATCH': (x) => {
      x.header.status = 'BLOCKED';
      Object.assign(records(x)[0], { declared_fee_total_vnd: null, control_status: 'MISMATCH' });
    },
    'declared COD null, UNVERIFIABLE without a blocking line': (x) => {
      x.header.status = 'BLOCKED';
      Object.assign(records(x)[0], {
        declared_cod_total_vnd: null,
        control_status: 'UNVERIFIABLE',
      });
    },
  });
  // What the writer really stores for a blank declared total reads: UNVERIFIABLE, BLOCKED.
  const blank = report(stage([HEADER, ONE.replace('150000,28600', ',28600')].join('\r\n')));
  assert.deepEqual(blank.blocking_reasons, ['LINE_ERRORS', 'BATCH_UNVERIFIABLE']);
});

test('AC-IMP-02-04 a batch control result other than the one its lines derive fails closed', () => {
  const blocked = (status: string) => (x: Staged) => {
    x.header.status = 'BLOCKED';
    records(x)[0].control_status = status;
  };
  // MATCHED as written.
  failsClosed(stage([HEADER, ONE].join('\r\n')), {
    'MATCHED stored as MISMATCH': blocked('MISMATCH'),
    'MATCHED stored as UNVERIFIABLE': blocked('UNVERIFIABLE'),
    'totals and declared totals moved together (still MATCHED)': (x) => {
      Object.assign(records(x)[0], { cod_total_vnd: 150001, declared_cod_total_vnd: 150001 });
    },
    'fee total other than the line sum': (x) => {
      Object.assign(records(x)[0], { fee_total_vnd: 1, declared_fee_total_vnd: 1 });
    },
  });
  // MISMATCH as written (declared fee 48 950, lines 28 600).
  failsClosed(stage([HEADER, L1].join('\r\n')), {
    'MISMATCH stored as UNVERIFIABLE': blocked('UNVERIFIABLE'),
    'MISMATCH stored as MATCHED (STAGED)': (x) => {
      x.header.status = 'STAGED';
      records(x)[0].control_status = 'MATCHED';
    },
  });
  // UNVERIFIABLE as written: the COD cell is invalid, a blocking line of the batch.
  const bad = L1.replace(',150000,22000', ',x,22000');
  failsClosed(stage([HEADER, bad].join('\r\n')), {
    'UNVERIFIABLE stored as MISMATCH': blocked('MISMATCH'),
    'UNVERIFIABLE stored as MATCHED with totals equal': (x) => {
      Object.assign(records(x)[0], { control_status: 'MATCHED', declared_cod_total_vnd: 0 });
      records(x)[0].declared_fee_total_vnd = records(x)[0].fee_total_vnd;
    },
  });
  // A stored blocking line makes its batch UNVERIFIABLE even when another line of it is lost.
  const lost = stage([HEADER, bad, L2].join('\r\n'), (l) => l.row_number !== 2);
  assert.equal(report(lost).lines.accounted, false);
  failsClosed(lost, {
    'MATCHED batch holding a blocking line, other line lost': (x) => {
      const r = records(x)[0];
      Object.assign(r, { control_status: 'MATCHED', declared_cod_total_vnd: r.cod_total_vnd });
      r.declared_fee_total_vnd = r.fee_total_vnd;
    },
  });
});

test('AC-IMP-02-04 a line status other than the one its issues derive fails closed', () => {
  // Row 1 VALID, row 2 WARNING (no weight), row 3 ERROR (no waybill).
  const s = stage([HEADER, L1, L2.replace(',1200,', ',,'), L1.replace('GH123', '')].join('\r\n'));
  const restatus = (from: string, to: string) => (x: Staged) => {
    shape(x, from).status = to;
    const t = x.tally as unknown as Record<string, number>;
    t[from.toLowerCase()] -= 1;
    t[to.toLowerCase()] += 1;
  };
  failsClosed(s, {
    'VALID line stored WARNING (no issue)': restatus('VALID', 'WARNING'),
    'WARNING line stored VALID (carries a warning)': restatus('WARNING', 'VALID'),
    'WARNING line stored ERROR (no blocking issue)': restatus('WARNING', 'ERROR'),
    'ERROR line stored WARNING (demoted, carries a blocking issue)': restatus('ERROR', 'WARNING'),
    'ERROR line stored VALID': restatus('ERROR', 'VALID'),
    'blocking without any issue': (x) => (shape(x, 'ERROR').issued = false),
    'shape flag not a boolean': (x) => (shape(x, 'ERROR').blocking = 'true'),
    'shapes that do not add up to the tally': (x) => {
      shape(x, 'VALID').line_count = 2;
    },
    'the same shape twice': (x) => x.shapes.push({ ...shape(x, 'VALID') }),
    'a stored issues value of []': (x) => (x.tally.malformed_issues = 1),
    'a line amount out of the writer domain': (x) => (x.tally.amount_out_of_domain = 1),
    'a line fee total other than its fee sum': (x) => (x.tally.fee_total_not_derived = 1),
    'an amount NULL without its issue': (x) => (x.tally.amount_null_unflagged = 1),
    'more blocking lines than lines in a batch': (x) => (x.lineBatches[0].blocking_lines = 9),
    'a batch line sum that is not a count': (x) => (x.lineBatches[0].cod_total_vnd = '1'),
  });
});

test('AC-IMP-02-04 an import status other than the one its lines and batches derive fails closed', () => {
  failsClosed(stage([HEADER, ONE].join('\r\n')), {
    'STAGED stored as BLOCKED': (x) => (x.header.status = 'BLOCKED'),
  });
  failsClosed(stage([HEADER, L1].join('\r\n')), {
    'BLOCKED (MISMATCH) stored as STAGED': (x) => (x.header.status = 'STAGED'),
  });
});

/** Deterministic PRNG (mulberry32) so a failing input can be replayed. */
function rng(seed: number) {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const COLUMNS = HEADER.split(',');
const FEES = COLUMNS.filter((c) => c.startsWith('fee_'));

/** A varied template v1 file: several batches, matched or not, and every kind of line issue. */
function randomFile(next: () => number, seed: number) {
  const pick = <T>(xs: readonly T[]) => xs[Math.floor(next() * xs.length)];
  const amount = () => String(pick([0, 1, 500, 22000, 9_999_999_999, Math.floor(next() * 1e6)]));
  const out: string[] = [HEADER];
  const batches = 1 + Math.floor(next() * 3);
  for (let b = 0; b < batches; b++) {
    const ref = pick(['B1', 'B2', `R-${seed}.${b}/x`, 'Z']);
    const cells = Array.from({ length: 1 + Math.floor(next() * 6) }, (_, i) => {
      const c: Record<string, string> = {
        waybill: `W${seed}-${b}-${i}`,
        source_order_id: pick(['', 'SO-1']),
        batch_ref: ref,
        reported_on: '2026-11-30',
        cod_vnd: amount(),
        charged_weight_g: String(1 + Math.floor(next() * 9000)),
      };
      for (const f of FEES) c[f] = amount();
      return c;
    });
    const cod = cells.reduce((s, c) => s + Number(c.cod_vnd), 0);
    const fee = cells.reduce((s, c) => s + FEES.reduce((t, f) => t + Number(c[f]), 0), 0);
    const matched = next() < 0.6;
    for (const c of cells) {
      c.batch_total_cod_vnd = String(matched ? cod : cod + 1);
      c.batch_total_fee_vnd = String(fee);
    }
    const mutations: Array<(c: Record<string, string>) => void> = [
      (c) => (c.charged_weight_g = ''),
      (c) => (c.charged_weight_g = '5kg'),
      (c) => (c.cod_vnd = pick(['', 'x', '1.5'])),
      (c) => (c[pick(FEES)] = pick(['', '-1'])),
      (c) => (c.batch_total_cod_vnd = ''),
      (c) => (c.batch_total_fee_vnd = '1'),
      (c) => (c.waybill = pick(['', 'G H'])),
      (c) => (c.batch_ref = pick(['', 'b r'])),
      (c) => (c.reported_on = '2026-02-30'),
      (c) => (c.source_order_id = 'x'.repeat(129)),
      (c) => (c.waybill = cells[0].waybill),
    ];
    for (const c of cells) {
      if (next() < 0.3) pick(mutations)(c);
      out.push(COLUMNS.map((k) => c[k]).join(',') + (next() < 0.03 ? ',extra' : ''));
      if (next() < 0.05) out.push('');
    }
  }
  return out.join(next() < 0.5 ? '\r\n' : '\n');
}

test('AC-IMP-02-04 every output of the real writer reads, and the derivations equal its own (property)', () => {
  const seen = { STAGED: 0, BLOCKED: 0, MATCHED: 0, MISMATCH: 0, UNVERIFIABLE: 0, lost: 0 };
  for (let seed = 1; seed <= 400; seed++) {
    const next = rng(seed);
    const out = validateStatement(randomFile(next, seed));
    // The replicated rules give exactly what the writer stored.
    const blocking = (l: StatementLine) => l.issues.some((i) => i.severity === 'BLOCKING');
    for (const l of out.lines) {
      assert.equal(
        writerLineStatus({ blocking: blocking(l), issued: l.issues.length > 0 }),
        l.status
      );
    }
    for (const b of out.batches) {
      const own = out.lines.filter((l) => l.batch_ref === b.batch_ref);
      const facts = { ...b, blocking: own.some(blocking) };
      assert.equal(writerControlStatus(facts), b.control_status, `seed ${seed}`);
      assert.ok(!declaredTotalMissing(b) || facts.blocking, `seed ${seed}: null declared`);
      seen[b.control_status] += 1;
    }
    const errors = out.lines.filter((l) => l.status === 'ERROR').length;
    const control = out.batches.map((b) => b.control_status);
    assert.equal(writerImportStatus(errors, control), out.status, `seed ${seed}`);
    seen[out.status] += 1;
    // The reader accepts every writer output (no false 500) and accounts for every line.
    const r = report(stageOutput(out));
    assert.equal(r.lines.accounted, true, `seed ${seed}`);
    assert.equal(r.status, out.status);
    // A lost line stays D3 (200 LINES_UNACCOUNTED), never a false 500.
    if (out.lines.length > 1) {
      const gone = out.lines[Math.floor(next() * out.lines.length)].row_number;
      const lost = report(stageOutput(out, (l) => l.row_number !== gone));
      assert.ok(lost.blocking_reasons.includes('LINES_UNACCOUNTED'), `seed ${seed} lost`);
      seen.lost += 1;
    }
  }
  // The generator really covers every status the writer derives.
  for (const [k, n] of Object.entries(seen)) assert.ok(n > 10, `${k} seen ${n} times`);
});
