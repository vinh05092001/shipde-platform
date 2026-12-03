import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import { hasRequestBody, rewriteValidationPath } from './statement-read-guard';
import { validateStatement, type StatementLine } from './statement-lines';
import {
  type BatchLineRow,
  buildValidationReport,
  StoredValidationError,
  type IssueGroupRow,
  type LineTally,
} from './statement-validation';

const HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
const L1 = 'GH123,SO-1,B1,2026-11-30,150000,22000,1000,3000,0,0,2600,500,150000,48950';
const L2 = 'GH124,,B1,2026-11-30,0,18000,0,0,500,0,1850,1200,150000,48950';
const ONE = L1.replace('150000,48950', '150000,28600');
const ID = '6f1c1c2e-8f5e-4a59-9a43-2c1d7f0b9e11';
const ACCOUNT = '0b8f9d6a-3c2e-4f1b-8a7d-5e6f7a8b9c0d';

/** What the importer stores (FEAT-IMP-04), and what the SQL tally and groups read back from it. */
function stage(csv: string, keep = (_l: StatementLine) => true) {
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
  const tally: LineTally = {
    stored: lines.length,
    valid: lines.filter((l) => l.status === 'VALID').length,
    warning: lines.filter((l) => l.status === 'WARNING').length,
    error: lines.filter((l) => l.status === 'ERROR').length,
    error_with_blocking: lines.filter((l) => l.status === 'ERROR' && has(l, 'BLOCKING')).length,
    warning_with_warning_only: lines.filter(
      (l) => l.status === 'WARNING' && has(l, 'WARNING') && !has(l, 'BLOCKING')
    ).length,
    blocking_lines: lines.filter((l) => has(l, 'BLOCKING')).length,
    warning_lines: lines.filter((l) => has(l, 'WARNING')).length,
    max_row: Math.max(0, ...lines.map((l) => l.row_number)),
    malformed_issues: 0,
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
const report = (s: ReturnType<typeof stage>) =>
  buildValidationReport(s.header, s.tally, s.groups, s.lineBatches);

test('AC-IMP-02-01 a STAGED import with warnings only is promotable; warnings are non-blocking', () => {
  // Row 2 has no weight (DATA_INCOMPLETE), a blank record sits between rows 2 and 4.
  const csv = [HEADER, L1, L2.replace(',1200,', ',,'), '', L1.replace('GH123', 'GH125')]
    .join('\r\n')
    .replace(/150000,48950/g, '300000,77550');
  const r = report(stage(csv));
  assert.equal(r.status, 'STAGED');
  assert.equal(r.promotable, true);
  assert.deepEqual(r.blocking_reasons, []);
  assert.deepEqual(r.lines, {
    declared: 3,
    stored: 3,
    valid: 2,
    warning: 1,
    error: 0,
    blank_rows_skipped: 1,
    accounted: true,
  });
  assert.deepEqual(r.blocking, { line_count: 0, issue_count: 0 });
  assert.deepEqual(r.non_blocking, { line_count: 1, issue_count: 1 });
  assert.deepEqual(r.issues, [
    {
      severity: 'WARNING',
      field: 'charged_weight_g',
      code: 'DATA_INCOMPLETE',
      issue_count: 1,
      line_count: 1,
      first_rows: [2],
    },
  ]);
  assert.deepEqual(r.batches, { total: 1, matched: 1, mismatch: 0, unverifiable: 0 });
});

test('AC-IMP-02-02 blocking and non-blocking issues are counted apart, blocking groups first', () => {
  const bad = Array.from({ length: 7 }, (_, i) =>
    L2.replace('GH124', `GH2${i}`).replace(',0,18000', ',x,18000')
  );
  const csv = [HEADER, L1, ...bad, L1].join('\r\n');
  const r = report(stage(csv));
  assert.equal(r.status, 'BLOCKED');
  assert.equal(r.promotable, false);
  assert.deepEqual(r.blocking_reasons, ['LINE_ERRORS', 'BATCH_UNVERIFIABLE']);
  assert.deepEqual(r.blocking, { line_count: 7, issue_count: 7 });
  assert.deepEqual(r.non_blocking, { line_count: 1, issue_count: 1 });
  assert.deepEqual(
    r.issues.map((i) => [i.severity, i.field, i.code, i.issue_count, i.first_rows]),
    [
      ['BLOCKING', 'cod_vnd', 'INVALID_AMOUNT', 7, [2, 3, 4, 5, 6]],
      ['WARNING', 'waybill', 'DUPLICATE_WAYBILL', 1, [9]],
    ]
  );
  const mismatch = report(stage([HEADER, L1.replace('150000,48950', '150001,48950')].join('\n')));
  assert.deepEqual(mismatch.blocking_reasons, ['BATCH_MISMATCH']);
  assert.equal(mismatch.promotable, false);
});

test('AC-IMP-02-03 a line missing from storage or a demoted error is never silent', () => {
  const csv = [HEADER, L1, L2].join('\r\n');
  const lost = report(stage(csv, (l) => l.row_number !== 2));
  assert.equal(lost.status, 'STAGED');
  assert.equal(lost.lines.accounted, false);
  assert.equal(lost.lines.stored, 1);
  assert.deepEqual(lost.blocking_reasons, ['LINES_UNACCOUNTED']);
  assert.equal(lost.promotable, false, 'a STAGED import with a lost line cannot be promoted');

  const s = stage([HEADER, L1.replace('GH123', ''), L2].join('\r\n'));
  s.tally.error_with_blocking = 0;
  assert.equal(report(s).lines.accounted, false, 'an ERROR line must carry a blocking issue');
});

test('AC-IMP-02-03 a line whose batch record is missing blocks promotion', () => {
  const s = stage([HEADER, ONE].join('\r\n'));
  assert.equal(report(s).promotable, true);
  const noRecord = structuredClone(s);
  noRecord.header.batches = [];
  const r = report(noRecord);
  assert.equal(r.lines.accounted, false);
  assert.deepEqual(r.blocking_reasons, ['LINES_UNACCOUNTED']);
  assert.equal(r.promotable, false, 'a line without its batch control result cannot be promoted');
  const short = structuredClone(s);
  short.lineBatches[0].line_count = 2;
  assert.equal(report(short).promotable, false, 'batch line counts must agree');
  const extra = structuredClone(s);
  extra.lineBatches = [];
  assert.equal(report(extra).promotable, false, 'a batch record without lines is unaccounted');
});

test('AC-IMP-02-03 a WARNING line with no warning issue is never silent', () => {
  const s = stage([HEADER, ONE.replace(',500,', ',,')].join('\r\n'));
  assert.equal(report(s).promotable, true);
  // The stored issues of the WARNING line were replaced with [].
  s.tally.warning_lines = 0;
  s.tally.warning_with_warning_only = 0;
  s.groups = [];
  const r = report(s);
  assert.equal(r.lines.warning, 1);
  assert.equal(r.lines.accounted, false);
  assert.deepEqual(r.blocking_reasons, ['LINES_UNACCOUNTED']);
  assert.equal(r.promotable, false);
});

test('AC-IMP-02-02 blocking.line_count counts the lines carrying a blocking issue (D4)', () => {
  // A stored WARNING line carries a BLOCKING issue: unaccounted, and the tally says so.
  const s = stage([HEADER, ONE.replace(',500,', ',,')].join('\r\n'));
  s.tally.blocking_lines = 1;
  s.tally.warning_with_warning_only = 0;
  s.groups.push({
    severity: 'BLOCKING',
    field: 'cod_vnd',
    code: 'INVALID_AMOUNT',
    issue_count: 1,
    line_count: 1,
    first_rows: [1],
  });
  const r = report(s);
  assert.deepEqual(r.blocking_reasons, ['LINES_UNACCOUNTED']);
  assert.deepEqual(r.blocking, { line_count: 1, issue_count: 1 });
});

test('AC-IMP-02-04 issue fields that are not JSON strings read as NULL and fail closed', async () => {
  const { StatementValidationService } = await import('./statement-validation.service');
  let sql: Prisma.Sql | undefined;
  const tx = {
    $queryRaw: (q: TemplateStringsArray, ...values: unknown[]) => {
      sql = Prisma.sql(q, ...values);
      return Promise.resolve([]);
    },
  };
  const service = Object.create(StatementValidationService.prototype) as {
    issueGroups: (t: unknown, i: string, m: string) => Promise<unknown>;
  };
  await service.issueGroups(tx, ID, ACCOUNT);
  const text = sql?.sql.replace(/\s+/g, ' ') ?? '';
  for (const key of ['severity', 'field', 'code']) {
    assert.ok(
      text.includes(
        `CASE WHEN jsonb_typeof(i->'${key}') = 'string' THEN i->>'${key}' END AS ${key}`
      ),
      `${key} must be type-checked before ->> turns 123 or true into text`
    );
  }
  const broken = stage([HEADER, ONE.replace(',500,', ',,')].join('\r\n'));
  broken.groups[0].field = null;
  assert.throws(() => report(broken), StoredValidationError);
});

test('AC-IMP-02-04 stored data of an unknown shape fails closed instead of being guessed', () => {
  const s = stage([HEADER, L1, L2].join('\r\n'));
  const broken: Array<(x: ReturnType<typeof stage>) => void> = [
    (x) => (x.header.status = 'PROMOTED'),
    (x) => (x.header.batches = [{ control_status: 'OK' }]),
    (x) => (x.tally.stored = -1),
    (x) =>
      x.groups.push({
        severity: 'INFO',
        field: 'a',
        code: 'b',
        issue_count: 1,
        line_count: 1,
        first_rows: [1],
      }),
    (x) =>
      x.groups.push({
        severity: 'WARNING',
        field: 'a',
        code: 'b',
        issue_count: 1,
        line_count: 1,
        first_rows: [],
      }),
  ];
  for (const breakIt of broken) {
    const copy = structuredClone(s);
    breakIt(copy);
    assert.throws(() => report(copy), StoredValidationError);
  }
});

test('AC-IMP-02-04 a batch record missing or mistyping any stored field fails closed (D6)', () => {
  const s = stage([HEADER, ONE].join('\r\n'));
  assert.equal(report(s).promotable, true, 'the stored record as written is complete');
  const record = (s.header.batches as Record<string, unknown>[])[0];
  const broken: Array<Record<string, unknown> | null | string> = [
    // The round 2 finding: the four batch totals are missing, the rest still reads MATCHED.
    { batch_ref: 'B1', line_count: 1, control_status: 'MATCHED' },
    null,
    'B1',
  ];
  const fields = [
    'cod_total_vnd',
    'fee_total_vnd',
    'declared_cod_total_vnd',
    'declared_fee_total_vnd',
  ] as const;
  for (const f of fields) {
    const { [f]: _gone, ...rest } = record;
    broken.push(rest);
    for (const bad of ['150000', -1, 1.5, true, 2 ** 53]) broken.push({ ...record, [f]: bad });
  }
  broken.push({ ...record, cod_total_vnd: null }, { ...record, fee_total_vnd: null });
  broken.push({ ...record, line_count: 0 });
  // MATCHED is a control result: the stored totals must equal the declared ones.
  broken.push({ ...record, declared_fee_total_vnd: null });
  broken.push({ ...record, declared_cod_total_vnd: 1 });
  for (const b of broken) {
    const copy = structuredClone(s);
    copy.header.batches = [b];
    assert.throws(() => report(copy), StoredValidationError, JSON.stringify(b));
  }
  // A declared total the carrier left blank is stored as null; that record is a valid MISMATCH.
  const blank = structuredClone(s);
  blank.header.status = 'BLOCKED';
  blank.header.batches = [{ ...record, declared_cod_total_vnd: null, control_status: 'MISMATCH' }];
  assert.equal(report(blank).batches.mismatch, 1);
});

test('AC-IMP-02-04 a stored line whose issues are not a JSON array fails closed (D6)', () => {
  const s = stage([HEADER, L1, L2].join('\r\n'));
  assert.doesNotThrow(() => report(s));
  s.tally.malformed_issues = 1;
  assert.throws(() => report(s), StoredValidationError);
});

test('AC-IMP-02-05 an undecodable id is rewritten to a fixed unknown id; a GET body is refused', () => {
  const base = '/api/v1/carrier-statements/imports';
  assert.equal(
    rewriteValidationPath(`${base}/%FF/validation?x=1`),
    `${base}/invalid/validation?x=1`
  );
  assert.equal(rewriteValidationPath(`${base}/${ID}/validation`), `${base}/${ID}/validation`);
  assert.equal(rewriteValidationPath(`${base}/%FF`), `${base}/%FF`, 'other routes are untouched');
  assert.equal(hasRequestBody({ 'content-length': '00' }), false);
  assert.equal(hasRequestBody({}), false);
  assert.equal(hasRequestBody({ 'content-length': '2' }), true);
  assert.equal(hasRequestBody({ 'transfer-encoding': 'chunked' }), true);
  assert.equal(hasRequestBody({ 'content-length': '1e1' }), true);
});
