import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type {
  CarrierStatementImport as ImportRow,
  CarrierStatementImportLine as LineRow,
} from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { lineRow, toImport } from './carrier-statements.service';
import { STATEMENT_RULE_VERSIONS, validateStatement } from './statement-lines';
import { withImportJson, withLineJson } from './statement-read-json';
import { importSummary, lineView, storedJson } from './statement-read-views';

const SHOP = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const ACCOUNT = '0b6d7c1e-8f4a-4c2b-9a1d-3e5f6a7b8c9d';
const IMPORT = '2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a';
const USER = '3e4f5a6b-7c8d-4e9f-8a1b-2c3d4e5f6a7b';

const HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
const L1 = 'GH123,SO-1,BATCH-A,2026-11-30,150000,22000,1000,3000,0,0,2600,500,150000,48950';
const L2 = 'GH124,,BATCH-A,2026-11-30,0,18000,0,0,500,0,1850,1200,150000,48950';
/** Every shape the A1 writer produces: clean, warnings, each blocking issue, each batch outcome. */
const FILES = {
  clean: [HEADER, L1, L2],
  noWeight: [HEADER, L1, L2.replace(',1200,', ',,')],
  duplicate: [HEADER, L1, L1].map((l) => l.replace('150000,48950', '300000,57200')),
  badAmount: [HEADER, 'GH126,,BATCH-B,2026-11-30,1.5,1000,0,0,0,0,0,100,0,1000'],
  badDate: [HEADER, L1.replace('2026-11-30', '2026-02-30')],
  required: [HEADER, ',SO-9,,,,,,,,,,,,'],
  badWeight: [HEADER, L1.replace(',500,', ',x,')],
  badOrder: [HEADER, L1.replace('SO-1', 'S'.repeat(129))],
  extra: [HEADER, `${L1},X`],
  mismatch: [HEADER, L1.replace('150000,48950', '150001,28600')],
  inconsistent: [HEADER, L1, L2.replace('150000,48950', '150000,48951')],
  hugeTotal: [HEADER, L1.replace('150000,48950', '9007199254740991,28600')],
};

/** What Prisma hands back for a JSONB column: a JSON round-trip of what the writer stored. */
const jsonb = <T>(v: T): T => JSON.parse(JSON.stringify(v));

function stored(csv: string[]) {
  const checked = validateStatement(csv.join('\r\n'));
  const count = (s: string) => checked.lines.filter((l) => l.status === s).length;
  const row: ImportRow = {
    id: IMPORT,
    merchant_id: SHOP,
    carrier_account_id: ACCOUNT,
    revision: 1,
    status: checked.status,
    file_name: 'statement.csv',
    file_size_bytes: 100,
    file_sha256: 'b'.repeat(64),
    storage_path: 's3://bucket/key.csv',
    ...STATEMENT_RULE_VERSIONS,
    line_count: checked.lines.length,
    error_line_count: count('ERROR'),
    warning_line_count: count('WARNING'),
    batches: jsonb(checked.batches) as unknown as ImportRow['batches'],
    created_by: USER,
    created_at: new Date('2026-12-03T10:00:00.000Z'),
  };
  const lines = checked.lines.map((l, i): LineRow => {
    const data = lineRow(SHOP, IMPORT, l);
    return {
      ...data,
      id: `${IMPORT.slice(0, -2)}${String(i).padStart(2, '0')}`,
      raw_payload: jsonb(data.raw_payload),
      issues: l.issues.length ? jsonb(l.issues) : null,
    } as LineRow;
  });
  return { row, lines };
}

function internal(fn: () => unknown, label: string) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException, label);
    const e = err as CanonicalApiException;
    assert.deepEqual([e.getStatus(), e.code, e.retryable], [500, 'INTERNAL_ERROR', false], label);
    return;
  }
  assert.fail(`${label}: expected a non-retryable 500`);
}
const isInternal = (e: unknown) =>
  e instanceof CanonicalApiException && e.getStatus() === 500 && !e.retryable;
/** A transaction whose text query answers `rows` (what `::text` selects from PostgreSQL). */
const fakeTx = (rows: unknown[]) => ({ $queryRaw: async () => rows }) as never;

test('AC-IMP-04-12 every shape the A1 writer stores reads back through the strict decoders', () => {
  for (const [name, csv] of Object.entries(FILES)) {
    const { row, lines } = stored(csv);
    const issueLines = lines.filter((l) => l.status !== 'VALID');
    const detail = toImport(row, issueLines);
    const summary = importSummary(row);
    assert.deepEqual(detail.batches, jsonb(row.batches), name);
    assert.deepEqual(summary.batches, detail.batches, name);
    assert.equal(
      detail.issues.length,
      issueLines.reduce((n, l) => n + (l.issues as unknown[]).length, 0),
      name
    );
    assert.equal('merchant_id' in summary || 'storage_path' in summary, false, name);
    for (const l of lines) assert.equal(lineView(l).row_number, l.row_number, name);
  }
});

const base = () => stored(FILES.noWeight);
const BATCH = jsonb(validateStatement(FILES.clean.join('\r\n')).batches[0]);

test('AC-IMP-04-12 one malformed stored value per field fails closed on every read', () => {
  const batches: unknown[] = [
    null,
    'B',
    [],
    { ...BATCH, extra: 1 },
    { ...BATCH, batch_ref: 1 },
    { ...BATCH, batch_ref: '' },
    { ...BATCH, line_count: 0 },
    { ...BATCH, line_count: 1.5 },
    { ...BATCH, cod_total_vnd: -1 },
    { ...BATCH, fee_total_vnd: '48950' },
    { ...BATCH, fee_total_vnd: 2 ** 53 },
    { ...BATCH, declared_cod_total_vnd: -1 },
    { ...BATCH, declared_fee_total_vnd: 1.5 },
    { ...BATCH, control_status: 'OK' },
    Object.fromEntries(Object.entries(BATCH).filter(([k]) => k !== 'control_status')),
  ];
  for (const batch of batches) {
    const { row } = base();
    const bad = { ...row, batches: [batch] as unknown as ImportRow['batches'] };
    internal(() => importSummary(bad), `list ${JSON.stringify(batch)}`);
    internal(() => toImport(bad, []), `detail ${JSON.stringify(batch)}`);
  }
  const rows: Partial<ImportRow>[] = [
    { batches: {} as ImportRow['batches'] },
    { status: 'DONE' },
    { revision: 0 },
    { file_size_bytes: 0 },
    { file_sha256: 'B'.repeat(64) },
    { mapping_version: 0 },
    { normalization_version: 1.5 },
    { line_count: 0 },
    { error_line_count: -1 },
    { warning_line_count: -1 },
    { created_at: new Date(Number.NaN) },
  ];
  for (const over of rows) {
    const bad = { ...base().row, ...over };
    internal(() => importSummary(bad), `list ${Object.keys(over)}`);
    internal(() => toImport(bad, []), `detail ${Object.keys(over)}`);
  }
  const warn = base().lines.find((l) => l.status === 'WARNING')!;
  const ISSUE = { field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' };
  const issues: unknown[] = [
    null,
    [],
    {},
    [null],
    [{ ...ISSUE, severity: 'INFO' }],
    [{ ...ISSUE, field: 1 }],
    [{ ...ISSUE, code: '' }],
    [{ ...ISSUE, extra: 'x' }],
    [{ field: ISSUE.field, code: ISSUE.code }],
    // The status must follow the issues exactly as the writer derives it.
    [{ ...ISSUE, severity: 'BLOCKING' }],
  ];
  for (const value of issues) {
    const bad = { ...warn, issues: value } as LineRow;
    internal(() => lineView(bad), `line issues ${JSON.stringify(value)}`);
    internal(() => toImport(base().row, [bad]), `detail issues ${JSON.stringify(value)}`);
  }
  const lines: Partial<LineRow>[] = [
    { status: 'VALID' },
    { status: 'STAGED' },
    { row_number: 0 },
    { charged_weight_g: -1 },
    { raw_sha256: 'x' },
    { raw_payload: [] },
    { raw_payload: { waybill: 1 } },
    { cod_vnd: -1n },
    { fee_vat_vnd: BigInt(Number.MAX_SAFE_INTEGER) + 1n },
    { reported_on: new Date(Number.NaN) },
  ];
  for (const over of lines)
    internal(() => lineView({ ...warn, ...over }), String(Object.keys(over)));
  const valid = base().lines.find((l) => l.status === 'VALID')!;
  internal(() => lineView({ ...valid, issues: [ISSUE] }), 'VALID line with issues');
});

test('AC-IMP-04-12 JSONB text is read without rounding: a fraction or exponent fails closed', async () => {
  const { row, lines } = base();
  const text = JSON.stringify(row.batches);
  const warn = lines.find((l) => l.status === 'WARNING')!;
  const issues = JSON.stringify(warn.issues);
  const raw = JSON.stringify(warn.raw_payload);
  // What PostgreSQL keeps in JSONB and Prisma would hand back already rounded to 1 or 100.
  const hidden = ['1.00000000000000001', '1.0', '1e2', '1E+2', '-0', '9007199254740993'];
  for (const literal of hidden) {
    const batches = text.replace(/"cod_total_vnd":\d+/, `"cod_total_vnd":${literal}`);
    internal(
      () => importSummary({ ...row, batches: storedJson(batches) as typeof row.batches }),
      `batches ${literal}`
    );
    const tx = fakeTx([{ id: IMPORT, merchant_id: SHOP, batches }]);
    const read = async () => (await withImportJson(tx, SHOP, [row])).map(importSummary);
    await assert.rejects(read, isInternal, `loaded batches ${literal}`);
    const bad = issues.replace('"WARNING"', `"WARNING","n":${literal}`);
    internal(() => storedJson(bad), `issues ${literal}`);
    const lineTx = fakeTx([{ row_number: warn.row_number, issues, raw_payload: `[${literal}]` }]);
    await assert.rejects(withLineJson(lineTx, SHOP, IMPORT, [warn]), isInternal, `raw ${literal}`);
  }
  internal(() => storedJson('{"a":{"b":1,"b":1}}'), 'duplicate key at any depth');
  for (const broken of [null, undefined, '', '{', 1])
    internal(() => storedJson(broken), `text ${String(broken)}`);
  // Exact integers and the stored strings read back unchanged through the loaders.
  const [loaded] = await withImportJson(fakeTx([{ id: IMPORT, batches: text }]), SHOP, [row]);
  assert.deepEqual(importSummary(loaded).batches, row.batches);
  const lineTx = fakeTx([{ row_number: warn.row_number, issues, raw_payload: raw }]);
  const [line] = await withLineJson(lineTx, SHOP, IMPORT, [warn]);
  assert.deepEqual(lineView(line), lineView(warn));
  // A row the text query did not return is corrupt, never shown from Prisma's rounded value.
  await assert.rejects(withImportJson(fakeTx([]), SHOP, [row]), isInternal);
  await assert.rejects(withLineJson(fakeTx([]), SHOP, IMPORT, [warn]), isInternal);
});

test('AC-IMP-04-12 dates outside 0000..9999 fail closed; in range they keep the contract format', () => {
  const { row, lines } = base();
  const line = lines[0];
  for (const at of ['+010000-01-01T00:00:00.000Z', '-000001-12-31T00:00:00.000Z']) {
    internal(() => lineView({ ...line, reported_on: new Date(at) }), `reported_on ${at}`);
    internal(() => importSummary({ ...row, created_at: new Date(at) }), `created_at ${at}`);
  }
  const year0 = new Date('0000-01-02T03:04:05.006Z');
  assert.equal(lineView({ ...line, reported_on: year0 }).reported_on, '0000-01-02');
  assert.equal(importSummary({ ...row, created_at: year0 }).created_at, '0000-01-02T03:04:05.006Z');
  const last = new Date('9999-12-31T23:59:59.999Z');
  assert.equal(importSummary({ ...row, created_at: last }).created_at, '9999-12-31T23:59:59.999Z');
});

/**
 * D17: a transaction that answers the text query the way PostgreSQL would for a table holding
 * `rows`: a row comes back only if every `<column> = $n` in the WHERE matches its bound value.
 */
function tenantTx(rows: Record<string, unknown>[], sql: string[]) {
  const $queryRaw = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    sql.push(strings.join('$'));
    const where = strings.map((s, i) => [/(\w+) = $/.exec(s)?.[1], values[i]] as const);
    const bound = where.filter(([column]) => column !== undefined);
    return rows.filter((r) => bound.every(([column, value]) => r[column!] === value));
  };
  return { $queryRaw } as never;
}

test('AC-IMP-04-12 the JSONB text reads bind the merchant next to the entity id', async () => {
  const { row, lines } = base();
  const warn = lines.find((l) => l.status === 'WARNING')!;
  const OTHER = '4f5a6b7c-8d9e-4f0a-9b1c-2d3e4f5a6b7c';
  const batches = JSON.stringify(row.batches);
  const issues = JSON.stringify(warn.issues);
  const raw = JSON.stringify(warn.raw_payload);
  const importRows = [{ id: IMPORT, merchant_id: SHOP, batches }];
  const lineRows = [{ ...warn, issues, raw_payload: raw }];
  const sql: string[] = [];
  // Given the owner's merchant id, both reads return the stored text.
  const [own] = await withImportJson(tenantTx(importRows, sql), SHOP, [row]);
  assert.deepEqual(importSummary(own).batches, row.batches);
  const [ownLine] = await withLineJson(tenantTx(lineRows, sql), SHOP, IMPORT, [warn]);
  assert.deepEqual(lineView(ownLine), lineView(warn));
  // Every query carries merchant_id in the same WHERE as the entity id.
  assert.equal(sql.length, 2);
  for (const q of sql) assert.match(q, /WHERE[\s\S]*merchant_id = \$::uuid/, q);
  // Given another merchant's id, the same entity ids return nothing and the read fails closed.
  await assert.rejects(withImportJson(tenantTx(importRows, []), OTHER, [row]), isInternal);
  const other = withLineJson(tenantTx(lineRows, []), OTHER, IMPORT, [warn]);
  await assert.rejects(other, isInternal);
});

test('AC-IMP-04-12 round 6: a stored JSONB null fails closed; SQL NULL on VALID reads []', async () => {
  const { row, lines } = base();
  const valid = lines.find((l) => l.status === 'VALID')!;
  const raw = JSON.stringify(valid.raw_payload);
  const show = async (issues: string | null, raw_payload: string) => {
    const tx = fakeTx([{ row_number: valid.row_number, issues, raw_payload }]);
    return (await withLineJson(tx, SHOP, IMPORT, [valid])).map(lineView);
  };
  // Given SQL NULL (what the A1 writer stores on a VALID line), the line shows no issues.
  assert.deepEqual((await show(null, raw))[0].issues, []);
  // Given 'null'::jsonb (::text gives the string "null"), the stored value is corrupt: 500.
  await assert.rejects(show('null', raw), isInternal, 'JSONB null issues');
  await assert.rejects(show(' null', raw), isInternal, 'JSONB null issues, spaced');
  // The same class: a JSONB null in raw_payload or batches is corrupt too, never an empty value.
  await assert.rejects(show(null, 'null'), isInternal, 'JSONB null raw_payload');
  const nullBatches = fakeTx([{ id: IMPORT, batches: 'null' }]);
  const summary = async () => (await withImportJson(nullBatches, SHOP, [row])).map(importSummary);
  await assert.rejects(summary, isInternal, 'JSONB null batches');
});
