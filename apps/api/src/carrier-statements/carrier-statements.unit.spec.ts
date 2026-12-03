import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { CarrierStatementsExceptionFilter } from './carrier-statements.filter';
import { parseStatementBody } from './statement-body-parser';
import { hasDuplicateKey } from './strict-json';
import { statementImportInput } from './statement-input';
import { StatementFileError, validateStatement } from './statement-lines';

const HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';
const csv = (...lines: string[]) => [HEADER, ...lines].join('\r\n');
// Batch B1: COD 150000 + 0, fees (22000+1000+3000+0+0+2600) + (18000+0+0+500+0+1850) = 48950.
const L1 = 'gh123,SO-1,B1,2026-11-30,150000,22000,1000,3000,0,0,2600,500,150000,48950';
const L2 = 'GH124,,B1,2026-11-30,0,18000,0,0,500,0,1850,1200,150000,48950';

const issuesOf = (text: string, row: number) =>
  validateStatement(text)
    .lines.find((l) => l.row_number === row)
    ?.issues.map((i) => i.code);

test('AC-IMP-04-01 a clean statement is STAGED with fee components, totals and line lineage', () => {
  const out = validateStatement(csv(L1, L2));
  assert.equal(out.status, 'STAGED');
  assert.deepEqual(out.batches, [
    {
      batch_ref: 'B1',
      line_count: 2,
      cod_total_vnd: 150000,
      fee_total_vnd: 48950,
      declared_cod_total_vnd: 150000,
      declared_fee_total_vnd: 48950,
      control_status: 'MATCHED',
    },
  ]);
  const [first, second] = out.lines;
  assert.equal(first.row_number, 1);
  assert.equal(first.waybill, 'GH123', 'waybills are normalized to upper case');
  assert.equal(first.raw_payload.waybill, 'gh123', 'the raw cell is kept as uploaded');
  assert.match(first.raw_sha256, /^[0-9a-f]{64}$/);
  assert.equal(first.fees.fee_vat_vnd, 2600);
  assert.equal(first.fee_total_vnd, 28600);
  assert.equal(second.source_order_id, null);
  assert.equal(second.status, 'VALID');
});

test('AC-IMP-04-02 bad lines and unmatched batch totals block the file; gaps only warn', () => {
  const bad = (cells: Record<number, string>) => {
    const parts = L1.split(',');
    for (const [i, v] of Object.entries(cells)) parts[Number(i)] = v;
    return parts.join(',');
  };
  assert.deepEqual(issuesOf(csv(bad({ 4: '1.5' })), 1), ['INVALID_AMOUNT']);
  assert.deepEqual(issuesOf(csv(bad({ 5: '-5' })), 1), ['INVALID_AMOUNT']);
  assert.deepEqual(issuesOf(csv(bad({ 6: '"1,000"' })), 1), ['INVALID_AMOUNT']);
  assert.deepEqual(issuesOf(csv(bad({ 3: '2026-02-30' })), 1), ['INVALID_DATE']);
  assert.deepEqual(issuesOf(csv(bad({ 0: '' })), 1), ['REQUIRED']);
  assert.deepEqual(issuesOf(csv(bad({ 2: 'B 1' })), 1), ['INVALID_FORMAT']);
  assert.deepEqual(issuesOf(csv(`${L1},extra`), 1), ['EXTRA_COLUMNS']);
  assert.equal(validateStatement(csv(bad({ 4: '1.5' }))).status, 'BLOCKED');

  const mismatch = validateStatement(csv(L1, L2.replace('18000', '18001')));
  assert.equal(mismatch.status, 'BLOCKED');
  assert.equal(mismatch.batches[0].control_status, 'MISMATCH');
  assert.ok(
    mismatch.lines.every((l) => l.status === 'VALID'),
    'every line is kept, none dropped'
  );

  const inconsistent = validateStatement(csv(L1, L2.replace(/150000,48950$/, '150000,48951')));
  assert.equal(inconsistent.batches[0].control_status, 'UNVERIFIABLE');
  assert.deepEqual(issuesOf(csv(L1, L2.replace(/150000,48950$/, '1,48950')), 2), [
    'BATCH_TOTAL_INCONSISTENT',
  ]);

  const warned = validateStatement(
    csv(bad({ 11: '', 12: '300000', 13: '57200' }), bad({ 12: '300000', 13: '57200' }))
  );
  assert.equal(warned.status, 'STAGED', 'warnings never block');
  assert.deepEqual(warned.lines[0].issues, [
    { field: 'charged_weight_g', code: 'DATA_INCOMPLETE', severity: 'WARNING' },
  ]);
  assert.equal(warned.lines[0].charged_weight_g, null);
  assert.deepEqual(
    warned.lines[1].issues.map((i) => i.code),
    ['DUPLICATE_WAYBILL']
  );
});

test('AC-IMP-04-03 files and bodies that are not template v1 are rejected before anything is stored', () => {
  const code = (text: string) => {
    try {
      validateStatement(text);
      return 'accepted';
    } catch (err) {
      return err instanceof StatementFileError ? err.code : 'other';
    }
  };
  assert.equal(code(`${HEADER},vat_extra_vnd\r\n${L1},1`), 'UNKNOWN_COLUMN');
  assert.equal(code(HEADER.replace(',fee_vat_vnd', '') + '\r\n' + L1), 'MISSING_COLUMN');
  assert.equal(code(HEADER), 'EMPTY_FILE');
  assert.equal(code(`${HEADER}\r\n"unterminated`), 'FILE_PARSE_ERROR');

  const fields = (body: unknown) => {
    try {
      statementImportInput(body);
      return [];
    } catch (err) {
      const res = (err as CanonicalApiException).getResponse() as {
        error: { fields: Array<{ field: string; code: string }> };
      };
      return res.error.fields.map((f) => `${f.field}:${f.code}`);
    }
  };
  const ok = {
    carrier_account_id: '5f0c3c1e-2a7b-4c11-9d1e-6a7b8c9d0e1f',
    file_name: 'ghn.csv',
    content: 'x',
  };
  assert.deepEqual(fields(ok), []);
  assert.deepEqual(fields({ ...ok, merchant_id: ok.carrier_account_id }), ['body:UNKNOWN_FIELD']);
  assert.deepEqual(fields({ ...ok, carrier_account_id: 'nope' }), [
    'carrier_account_id:INVALID_FORMAT',
  ]);
  assert.deepEqual(fields({ ...ok, file_name: '../ghn.xlsx' }), ['file_name:INVALID_FORMAT']);
  assert.deepEqual(fields({ ...ok, content: 'a\u0000b' }), ['content:INVALID_CONTENT']);
  assert.deepEqual(fields({ ...ok, content: 'a\ud800b' }), ['content:INVALID_CONTENT']);

  const json = 'application/json';
  assert.equal(hasDuplicateKey('{"a":"x","b":{"a":1},"c":"\\"a\\""}'), false);
  assert.equal(hasDuplicateKey('{"a":"x","\\u0061":"y"}'), true);
  assert.throws(() => parseStatementBody(json, Buffer.from('{"a":1,"a":2}')));
  // Round 3: the body goes through the module's one strict reader (strict-json.ts).
  assert.equal(hasDuplicateKey('[{"a":1},{"a":2}]'), false);
  assert.equal(hasDuplicateKey('{"b":[{"a":1,"\\u0061":2}]}'), true);
  assert.throws(() => parseStatementBody(json, Buffer.from('{"b":{"a":"x","a":"y"}}')));
  for (const literal of ['1.00000000000000001', '1.0', '1e0', '-0', '9007199254740993'])
    assert.throws(() => parseStatementBody(json, Buffer.from(`{"a":${literal}}`)), literal);
  assert.deepEqual(parseStatementBody(json, Buffer.from('{"a":[1,-2,0]}')), { a: [1, -2, 0] });
  assert.throws(() => parseStatementBody(json, Buffer.from('{"a":')));
  assert.throws(() => parseStatementBody('text/plain', Buffer.from('{}')));
  assert.throws(() => parseStatementBody(json, Buffer.from([0x7b, 0xff, 0x7d])));
  assert.deepEqual(parseStatementBody(`${json}; charset=utf-8`, Buffer.from('{"a":"b"}')), {
    a: 'b',
  });
});

function run(exception: unknown) {
  const sent: { status?: number; body?: Record<string, any>; headers: Record<string, string> } = {
    headers: {},
  };
  const res = {
    status(code: number) {
      sent.status = code;
      return res;
    },
    setHeader(name: string, value: string) {
      sent.headers[name.toLowerCase()] = value;
      return res;
    },
    end(text: string) {
      sent.body = JSON.parse(text);
      return res;
    },
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId: 'corr-unit-1' }),
      getResponse: () => res,
    }),
  } as unknown as ArgumentsHost;
  new CarrierStatementsExceptionFilter().catch(exception, host);
  return sent;
}

test('AC-IMP-04-06 every error carries the canonical envelope; non-HTTP errors give no detail', () => {
  const canonical = run(
    new CanonicalApiException(400, 'VALIDATION_ERROR', 'x', false, undefined, [
      { field: 'content', code: 'UNKNOWN_COLUMN', message: 'm', value: 'SECRET' } as never,
    ])
  );
  assert.equal(canonical.status, 400);
  assert.deepEqual(canonical.body?.meta, { correlation_id: 'corr-unit-1' });
  assert.deepEqual(canonical.body?.error.fields, [
    { field: 'content', code: 'UNKNOWN_COLUMN', message: 'm' },
  ]);
  assert.equal(canonical.headers['cache-control'], 'private, no-store');

  const session = run(new CanonicalApiException(401, 'SESSION_INVALID', 'x'));
  assert.equal(session.body?.error.next_action, 'LOGIN');

  const errors: string[] = [];
  const original = console.error;
  console.error = (line: string) => errors.push(line);
  try {
    const crash = run(new Error('relation "carrier_statement_imports" SECRET-MARKER'));
    assert.equal(crash.status, 500);
    assert.equal(crash.body?.error.code, 'INTERNAL_ERROR');
    assert.deepEqual(crash.body?.meta, { correlation_id: 'corr-unit-1' });
    assert.doesNotMatch(JSON.stringify(crash.body), /SECRET-MARKER|carrier_statement|stack/);
  } finally {
    console.error = original;
  }
  assert.equal(errors.length, 1);
  assert.doesNotMatch(errors[0], /SECRET-MARKER|corr-unit-1/, 'non-UUID correlation is withheld');
});

test('review round 1: inconsistent totals name the differing column; batch totals may exceed 10 digits', () => {
  const lineIssues = (text: string, row: number) =>
    validateStatement(text).lines.find((l) => l.row_number === row)?.issues;
  const blocking = (field: string) => ({
    field,
    code: 'BATCH_TOTAL_INCONSISTENT',
    severity: 'BLOCKING',
  });
  assert.deepEqual(lineIssues(csv(L1, L2.replace(/150000,48950$/, '150000,48951')), 2), [
    blocking('batch_total_fee_vnd'),
  ]);
  assert.deepEqual(lineIssues(csv(L1, L2.replace(/150000,48950$/, '1,48950')), 2), [
    blocking('batch_total_cod_vnd'),
  ]);
  assert.deepEqual(lineIssues(csv(L1, L2.replace(/150000,48950$/, '1,2')), 2), [
    blocking('batch_total_cod_vnd'),
    blocking('batch_total_fee_vnd'),
  ]);

  const big = (waybill: string) =>
    `${waybill},,B9,2026-11-30,6000000000,0,0,0,0,0,0,500,12000000000,0`;
  const out = validateStatement(csv(big('GH1'), big('GH2')));
  assert.equal(out.status, 'STAGED');
  assert.equal(out.batches[0].declared_cod_total_vnd, 12000000000);
  assert.equal(out.batches[0].control_status, 'MATCHED');
  // A declared total above MAX_SAFE_INTEGER, or with a sign, stays an invalid amount.
  const over = big('GH1').replace('12000000000', '90071992547409930');
  assert.deepEqual(issuesOf(csv(over), 1), ['INVALID_AMOUNT']);
  assert.deepEqual(issuesOf(csv(big('GH1').replace(',12000000000,', ',-1,')), 1), [
    'INVALID_AMOUNT',
  ]);
});

test('review round 1: a file name needs a name before .csv and no raw control or lone surrogate', () => {
  const ok = {
    carrier_account_id: '5f0c3c1e-2a7b-4c11-9d1e-6a7b8c9d0e1f',
    file_name: 'a.csv',
    content: 'x',
  };
  const rejected = (file_name: string) => {
    try {
      statementImportInput({ ...ok, file_name });
      return false;
    } catch {
      return true;
    }
  };
  assert.equal(rejected('a.csv'), false);
  assert.equal(rejected('.csv'), true);
  assert.equal(rejected('  .CSV '), true);
  assert.equal(rejected('\na.csv'), true);
  assert.equal(rejected('a\ud800.csv'), true);
  assert.equal(hasDuplicateKey('{"a'), false, 'an unterminated string never loops');
});
