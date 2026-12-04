import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import {
  ACCOUNT,
  failsClosed,
  HEADER,
  ID,
  L1,
  L2,
  ONE,
  report,
  type Staged,
  stage,
} from './statement-validation-fixture.test';

test('AC-IMP-02-04 a stored line with an unknown status fails closed (round 3 finding 1)', () => {
  // The SQL tally counts a line whose status is BOGUS in `unknown_status`, outside VALID/WARNING/ERROR.
  const s = stage([HEADER, L1, L2].join('\r\n'));
  failsClosed(s, {
    'one BOGUS line': (x) => {
      x.tally.valid = (x.tally.valid as number) - 1;
      x.tally.unknown_status = 1;
    },
    'unknown_status not a count': (x) => (x.tally.unknown_status = null),
  });
});

test('AC-IMP-02-04 the tally SQL counts unknown line statuses explicitly', async () => {
  const { StatementValidationService } = await import('./statement-validation.service');
  let sql: Prisma.Sql | undefined;
  const tx = {
    $queryRaw: (q: TemplateStringsArray, ...values: unknown[]) => {
      sql = Prisma.sql(q, ...values);
      return Promise.resolve([]);
    },
  };
  const service = Object.create(StatementValidationService.prototype) as {
    tally: (t: unknown, i: string, m: string) => Promise<unknown>;
  };
  await service.tally(tx, ID, ACCOUNT);
  const text = sql?.sql.replace(/\s+/g, ' ') ?? '';
  assert.ok(
    text.includes(
      "COUNT(*) FILTER (WHERE l.status IS NULL OR l.status NOT IN ('VALID', 'WARNING', 'ERROR'))::int AS unknown_status"
    ),
    'a line of an unknown status must be counted, not fall out of the status counts'
  );
  assert.ok(text.includes('COALESCE(MIN(l.row_number), 1)::int AS min_row'));
  assert.ok(
    text.includes(
      "COUNT(*) FILTER (WHERE l.status IN ('VALID', 'WARNING') AND (l.batch_ref IS NULL OR l.batch_ref = ''))::int AS missing_batch_ref"
    ),
    'a VALID or WARNING line without a batch reference must be counted, not left out of the batches'
  );
});

test('AC-IMP-02-04 a VALID or WARNING line without a batch reference fails closed (round 4 finding 2)', () => {
  // FEAT-IMP-04 makes a missing batch reference a blocking line error, so a non-ERROR line without
  // one was never written: with `batches: []` it would otherwise read as accounted and promotable.
  const one = stage([HEADER, ONE].join('\r\n'));
  failsClosed(one, {
    'VALID line with a NULL batch_ref and no batch record': (x) => {
      x.header.batches = [];
      x.lineBatches = [];
      x.tally.missing_batch_ref = 1;
    },
    'missing_batch_ref not a count': (x) => (x.tally.missing_batch_ref = null),
  });
  // An ERROR line without a batch reference is what the importer writes: it still reads.
  const r = report(stage([HEADER, L1.replace(',B1,', ',,')].join('\r\n')));
  assert.equal(r.status, 'BLOCKED');
  assert.equal(r.lines.accounted, true);
});

test('AC-IMP-02-04 an invalid stored header count fails closed (round 3 finding 2)', () => {
  const s = stage([HEADER, L1, L2].join('\r\n'));
  failsClosed(s, {
    'line_count -1': (x) => (x.header.line_count = -1),
    'line_count 0': (x) => (x.header.line_count = 0),
    'line_count 1.5': (x) => (x.header.line_count = 1.5),
    'line_count unsafe': (x) => (x.header.line_count = 2 ** 53),
    'line_count null': (x) => (x.header.line_count = null as unknown as number),
    'error_line_count -1': (x) => (x.header.error_line_count = -1),
    'warning_line_count -1': (x) => (x.header.warning_line_count = -1),
    'warning_line_count string': (x) => (x.header.warning_line_count = '0' as unknown as number),
    'error + warning above line_count': (x) => {
      x.header.status = 'BLOCKED';
      x.header.error_line_count = x.header.line_count;
      x.header.warning_line_count = 1;
    },
    'revision 0': (x) => (x.header.revision = 0),
    'revision 1.5': (x) => (x.header.revision = 1.5),
    'id empty': (x) => (x.header.id = ''),
    'carrier_account_id not a uuid': (x) => (x.header.carrier_account_id = 'acct'),
    'batches not an array': (x) => (x.header.batches = { B1: 1 }),
    'batch records hold more lines than the import': (x) => {
      (x.header.batches as Array<{ line_count: number }>)[0].line_count = x.header.line_count + 1;
    },
  });
});

test('AC-IMP-02-04 a header status that contradicts its own counts fails closed', () => {
  // FEAT-IMP-04 D6: STAGED exactly when no line is an ERROR and every batch is MATCHED.
  const clean = stage([HEADER, L1, L2].join('\r\n'));
  failsClosed(clean, {
    'BLOCKED without an error or unmatched batch': (x) => (x.header.status = 'BLOCKED'),
    'STAGED with an error line recorded': (x) => (x.header.error_line_count = 1),
    'STAGED with a MISMATCH batch': (x) => {
      const [b] = x.header.batches as Array<Record<string, unknown>>;
      b.declared_cod_total_vnd = null;
      b.control_status = 'MISMATCH';
    },
  });
  const blocked = stage([HEADER, L1.replace(',150000,22000', ',x,22000')].join('\r\n'));
  failsClosed(blocked, {
    'STAGED with error lines': (x) => (x.header.status = 'STAGED'),
  });
});

test('AC-IMP-02-04 an impossible stored line aggregate fails closed', () => {
  const s = stage([HEADER, L1, L2].join('\r\n'));
  failsClosed(s, {
    'tally row missing': (x) => (x.tally = undefined as unknown as Staged['tally']),
    'row number below 1': (x) => (x.tally.min_row = 0),
    'highest row below the stored line count': (x) => {
      x.tally.max_row = (x.tally.stored as number) - 1;
    },
    'valid string': (x) => (x.tally.valid = '2'),
    'line shapes missing': (x) => (x.shapes = []),
    'amount_out_of_domain not a count': (x) => (x.tally.amount_out_of_domain = null),
    'blocking lines above stored': (x) => (x.tally.blocking_lines = 3),
    'warning lines above stored': (x) => (x.tally.warning_lines = 3),
    'line batch ref empty': (x) => (x.lineBatches[0].batch_ref = ''),
    'line batch count 0': (x) => (x.lineBatches[0].line_count = 0),
  });
});

test('AC-IMP-02-04 an issue group outside what the importer writes fails closed', () => {
  const s = stage([HEADER, ONE.replace(',500,', ',,')].join('\r\n'));
  failsClosed(s, {
    'unknown field': (x) => (x.groups[0].field = 'colour'),
    'unknown code': (x) => (x.groups[0].code = 'BOGUS'),
    'blocking code as a warning': (x) => (x.groups[0].code = 'INVALID_AMOUNT'),
    'warning code as blocking': (x) => (x.groups[0].severity = 'BLOCKING'),
    'line_count 0': (x) => (x.groups[0].line_count = 0),
    'fewer issues than lines': (x) => (x.groups[0].line_count = 2),
    'first_rows longer than line_count': (x) => (x.groups[0].first_rows = [1, 2]),
    'first_rows not an array': (x) => (x.groups[0].first_rows = '{1}' as unknown as number[]),
    'row above the highest stored row': (x) => (x.groups[0].first_rows = [9]),
  });
  const two = stage([HEADER, L1.replace(',500,', ',,'), L2.replace(',1200,', ',,')].join('\r\n'));
  failsClosed(two, {
    'first_rows out of order': (x) => (x.groups[0].first_rows = [2, 1]),
    'first_rows repeated': (x) => (x.groups[0].first_rows = [1, 1]),
  });
});

test('AC-IMP-02-04 every issue the importer writes still reads (no false 500)', () => {
  const lines = [
    L1, // VALID
    L1.replace('GH123', ''), // REQUIRED
    L1.replace('GH123', 'G H'), // INVALID_FORMAT
    L1.replace('2026-11-30', '2026-02-30'), // INVALID_DATE
    L1.replace(',22000,', ',2.5,'), // INVALID_AMOUNT
    L1.replace(',500,', ',5kg,'), // INVALID_WEIGHT
    L1.replace(',500,', ',,'), // DATA_INCOMPLETE
    `${L1},extra`, // EXTRA_COLUMNS
    L1.replace('150000,48950', '150000,1'), // BATCH_TOTAL_INCONSISTENT
    L2, // DUPLICATE_WAYBILL below
    L2,
  ];
  const r = report(stage([HEADER, ...lines].join('\r\n')));
  const codes = new Set(r.issues.map((i) => i.code));
  for (const code of [
    'REQUIRED',
    'INVALID_FORMAT',
    'INVALID_DATE',
    'INVALID_AMOUNT',
    'INVALID_WEIGHT',
    'DATA_INCOMPLETE',
    'EXTRA_COLUMNS',
    'BATCH_TOTAL_INCONSISTENT',
    'DUPLICATE_WAYBILL',
  ]) {
    assert.ok(codes.has(code), code);
  }
  assert.equal(r.lines.accounted, true);
});

test('AC-IMP-02-04 a batch record with an extra key fails closed even with a line lost (round 11)', () => {
  // The writer emits exactly seven batch fields; losing a line cannot add one to the record (D6).
  const csv = [HEADER, L1, L2].join('\r\n');
  const last = Math.max(...stage(csv).lines.map((l) => l.row_number as number));
  const base = stage(csv, (l) => l.row_number !== last);
  assert.ok(report(base).blocking_reasons.includes('LINES_UNACCOUNTED'));
  const extra = (k: string) => (x: Staged) => {
    (x.header.batches as Array<Record<string, unknown>>)[0][k] = 1;
  };
  failsClosed(base, {
    'unexpected_count with a line lost': extra('unexpected_count'),
    'blocking_lines with a line lost': extra('blocking_lines'),
  });
  failsClosed(stage(csv), { 'unexpected_count, every line stored': extra('unexpected_count') });
});
