import 'reflect-metadata';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { parseCsv } from '../imports/imports.parser';
import {
  type BankBodyRequest,
  hasDuplicateTopLevelKey,
  parseBankStatementBody,
  readBankStatementBody,
  registerBankStatementBodyParser,
} from './bank-statement-body-parser';
import { bankStatementInput, decodeBase64 } from './bank-statement-input';
import {
  BankFileError,
  maskName,
  readBankStatement,
  readInstant,
  settleBankStatement,
} from './bank-statement-lines';
import { BankStatementsController } from './bank-statements.controller';
import { BankStatementsExceptionFilter } from './bank-statements.filter';

const HEADER =
  'transaction_id,posted_at,amount_vnd,direction,transfer_reference,counterparty_name,description';
const csv = (...lines: string[]) => [HEADER, ...lines].join('\r\n');
const C1 =
  'FT001,2026-11-30T09:15:00+07:00,1500000,CREDIT,GHN-BATCH-7,NGUYEN VAN AN,COD GHN 0901234567';
const D1 = 'FT002,2026-11-30T10:00:00Z,250000,debit,,TRAN THI BINH,Tien hang 0912345678';

const stage = (text: string, earlier = new Map<string, Set<string>>()) => {
  const lines = readBankStatement(text);
  return { lines, summary: settleBankStatement(lines, earlier) };
};
const codes = (text: string, row = 1) =>
  stage(text)
    .lines.find((l) => l.row_number === row)
    ?.issues.map((i) => i.code);

test('AC-IMP-05-01 a clean statement is STAGED with integer VND, lineage and privacy redaction', () => {
  const { lines, summary } = stage(csv(C1, D1));
  assert.deepEqual(summary, {
    status: 'STAGED',
    line_count: 2,
    error_line_count: 0,
    warning_line_count: 0,
    duplicate_line_count: 0,
    candidate_line_count: 1,
  });
  const [credit, debit] = lines;
  assert.equal(credit.posted_at, '2026-11-30T02:15:00.000Z');
  assert.equal(credit.amount_vnd, 1500000);
  assert.equal(credit.transfer_reference, 'GHN-BATCH-7');
  assert.equal(credit.counterparty_name_masked, 'N*** V*** A***');
  assert.equal(credit.raw_payload.counterparty_name, 'N*** V*** A***');
  assert.equal('description' in credit.raw_payload, false, 'free text stays in the raw file');
  assert.match(credit.raw_sha256, /^[0-9a-f]{64}$/);
  assert.match(credit.canonical_sha256!, /^[0-9a-f]{64}$/);
  assert.equal(debit.direction, 'DEBIT');
  assert.equal(debit.counterparty_name_masked, null, 'an outbound counterparty is dropped');
  assert.equal(debit.raw_payload.counterparty_name, '');
  assert.doesNotMatch(JSON.stringify(lines), /NGUYEN|TRAN THI|0901234567|0912345678/);
  assert.equal(maskName('  Lê   Thị '), 'L*** T***');
});

test('AC-IMP-05-02 bad lines block the whole file and every line is kept', () => {
  const cell = (i: number, v: string) => {
    const parts = C1.split(',');
    parts[i] = v;
    return csv(parts.join(','));
  };
  assert.deepEqual(codes(cell(2, '1.5')), ['INVALID_AMOUNT']);
  assert.deepEqual(codes(cell(2, '0')), ['INVALID_AMOUNT']);
  assert.deepEqual(codes(cell(2, '-5')), ['INVALID_AMOUNT']);
  assert.deepEqual(codes(cell(2, '"1,000"')), ['INVALID_AMOUNT']);
  assert.deepEqual(codes(cell(2, '1234567890123')), ['INVALID_AMOUNT']);
  assert.deepEqual(codes(cell(1, '2026-02-30T09:00:00+07:00')), ['INVALID_DATE']);
  assert.deepEqual(codes(cell(1, '2026-11-30 09:00:00')), ['INVALID_DATE'], 'no guessed offset');
  assert.deepEqual(codes(cell(3, 'IN')), ['INVALID_VALUE']);
  assert.deepEqual(codes(cell(0, '')), ['REQUIRED']);
  assert.deepEqual(codes(cell(0, 'FT 1')), ['INVALID_FORMAT']);
  assert.deepEqual(codes(`${csv(C1)},extra`), ['EXTRA_COLUMNS']);
  assert.equal(readInstant('2026-11-30T23:59:60Z'), null);
  assert.equal(readInstant('2026-11-30T10:00:00+15:00'), null);

  const blocked = stage(csv(C1, cell(2, '1.5').split('\r\n')[1].replace('FT001', 'FT003')));
  assert.equal(blocked.summary.status, 'BLOCKED');
  assert.equal(blocked.summary.line_count, 2);
  assert.equal(blocked.lines[1].status, 'ERROR');
  assert.equal(blocked.lines[1].amount_vnd, null, 'never rounded');

  const warned = stage(csv(C1.replace('NGUYEN VAN AN', `"A${'x'.repeat(300)}"`)));
  assert.equal(warned.summary.status, 'STAGED', 'a bad name only warns and is dropped');
  assert.equal(warned.lines[0].counterparty_name_masked, null);
});

test('AC-IMP-05-03 a file that is not template v1 and a malformed body are refused', () => {
  const fileError = (text: string) =>
    assert.throws(
      () => readBankStatement(text),
      (e: unknown) => e instanceof BankFileError
    );
  fileError(`${HEADER},iban\r\n${C1},x`);
  fileError('transaction_id,posted_at,amount_vnd\r\nFT1,2026-11-30T09:00:00Z,1');
  fileError(HEADER);
  fileError(`${HEADER}\r\n"unterminated`);
  assert.throws(() => readBankStatement(`${HEADER},iban\r\n${C1},x`), /UNKNOWN_COLUMN/);

  assert.equal(decodeBase64('QUJD')?.toString(), 'ABC');
  assert.equal(decodeBase64('QUJ'), null);
  assert.equal(decodeBase64('QU=D'), null);
  assert.equal(decodeBase64('QUI=')?.toString(), 'AB');
  assert.equal(decodeBase64('QUJ='), null, 'non-canonical padding bits');
  const fields = (body: unknown) => {
    try {
      bankStatementInput(body);
    } catch (e) {
      return ((e as CanonicalApiException).getResponse() as { error: { fields: [] } }).error.fields;
    }
    return [];
  };
  assert.deepEqual(
    fields({ file_name: 'a.csv', content_base64: 'QUJD', merchant_id: 'x' }).map(
      (f: { code: string }) => f.code
    ),
    ['UNKNOWN_FIELD']
  );
  assert.deepEqual(
    fields({ file_name: '../a.csv', content_base64: '' }).map((f: { field: string }) => f.field),
    ['file_name', 'content_base64']
  );
  assert.equal(
    bankStatementInput({ file_name: ' s.csv ', content_base64: 'QUJD' }).file_name,
    's.csv'
  );

  assert.equal(hasDuplicateTopLevelKey('{"a":1,"b":{"a":2},"c":[{"a":3}]}'), false);
  assert.equal(hasDuplicateTopLevelKey('{"a":"x\\"","a":"y"}'), true);
  assert.equal(hasDuplicateTopLevelKey('{"a":1,"\\u0061":2}'), true);
  const raw = Buffer.from('{"file_name":"a.csv"}');
  assert.deepEqual(parseBankStatementBody('application/json; charset=utf-8', raw), {
    file_name: 'a.csv',
  });
  assert.throws(() => parseBankStatementBody('text/plain', raw));
  assert.throws(() => parseBankStatementBody('application/json', Buffer.from([0x7b, 0xff, 0x7d])));
  assert.throws(() => parseBankStatementBody('application/json', Buffer.alloc(0)));
});

test('AC-IMP-05-04 repeated transactions are deduplicated in the file and against earlier imports', () => {
  const again = stage(csv(C1, C1, D1));
  assert.equal(again.summary.status, 'STAGED');
  assert.equal(again.summary.duplicate_line_count, 1);
  assert.equal(again.summary.candidate_line_count, 1, 'a duplicate is never a second receipt');
  assert.deepEqual(again.lines[1].issues, [
    { field: 'transaction_id', code: 'DUPLICATE_TRANSACTION', severity: 'WARNING' },
  ]);
  // The same instant written with another offset is the same transaction.
  const sameInstant = stage(csv(C1, C1.replace('09:15:00+07:00', '02:15:00Z')));
  assert.equal(sameInstant.summary.duplicate_line_count, 1);

  const conflict = stage(csv(C1, C1.replace('1500000', '1500001')));
  assert.equal(conflict.summary.status, 'BLOCKED');
  assert.deepEqual(
    conflict.lines[1].issues.map((i) => i.code),
    ['CONFLICTING_TRANSACTION']
  );

  const first = readBankStatement(csv(C1))[0];
  const earlier = new Map([['FT001', new Set([first.canonical_sha256!])]]);
  const overlap = stage(csv(C1, D1), earlier);
  assert.equal(overlap.summary.status, 'STAGED');
  assert.equal(overlap.lines[0].duplicate, true);
  assert.equal(overlap.summary.candidate_line_count, 0);
  const changed = stage(csv(C1.replace('GHN-BATCH-7', 'GHN-BATCH-8')), earlier);
  assert.equal(changed.summary.status, 'BLOCKED');
  assert.deepEqual(
    changed.lines[0].issues.map((i) => i.code),
    ['CONFLICTING_TRANSACTION']
  );
});

test('AC-IMP-05-06 the filter hides unexpected errors and never echoes submitted values', () => {
  const sent: Array<{ status: number; body: string; headers: Record<string, string> }> = [];
  const res = {
    headers: {} as Record<string, string>,
    statusCode: 0,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    setHeader(name: string, value: string) {
      this.headers[name] = value;
      return this;
    },
    end(body: string) {
      sent.push({ status: this.statusCode, body, headers: { ...this.headers } });
    },
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId: 'phone-0901234567' }),
      getResponse: () => res,
    }),
  } as unknown as ArgumentsHost;
  const filter = new BankStatementsExceptionFilter();
  const errors: string[] = [];
  const original = console.error;
  console.error = (line: string) => void errors.push(line);
  try {
    filter.catch(new Error('select * from secret'), host);
    filter.catch(
      new CanonicalApiException(400, 'VALIDATION_ERROR', 'Sai', false, undefined, [
        { field: 'file_name', code: 'INVALID_FORMAT', value: 'NGUYEN VAN AN' } as never,
      ]),
      host
    );
    filter.catch(new CanonicalApiException(401, 'SESSION_INVALID', 'Hết phiên'), host);
  } finally {
    console.error = original;
  }
  const [crash, field, session] = sent.map((s) => ({ ...s, json: JSON.parse(s.body) }));
  assert.equal(crash.status, 500);
  assert.equal(crash.json.error.code, 'INTERNAL_ERROR');
  assert.doesNotMatch(crash.body, /secret/);
  assert.equal(crash.headers['Cache-Control'], 'private, no-store');
  assert.equal(errors.length, 1);
  assert.doesNotMatch(errors[0], /secret|0901234567/);
  assert.deepEqual(field.json.error.fields, [{ field: 'file_name', code: 'INVALID_FORMAT' }]);
  assert.equal(session.json.error.next_action, 'LOGIN');
});

test('AC-IMP-05-04 review round 1: one dedupe pass seeded from earlier STAGED imports', () => {
  const first = readBankStatement(csv(C1))[0];
  const earlier = () => new Map([['FT001', new Set([first.canonical_sha256!])]]);
  const changed = C1.replace('1500000', '1400000');
  const issueCodes = (r: ReturnType<typeof stage>) =>
    r.lines.map((l) => l.issues.map((i) => i.code));

  // Both rows change a staged transaction: both block, neither is a duplicate of the other.
  const both = stage(csv(changed, changed), earlier());
  assert.deepEqual(issueCodes(both), [['CONFLICTING_TRANSACTION'], ['CONFLICTING_TRANSACTION']]);
  assert.equal(both.summary.error_line_count, 2);
  assert.equal(both.summary.warning_line_count, 0);
  assert.equal(both.summary.duplicate_line_count, 0);

  // Staged copy first, changed copy second: exactly one conflict on row 2, no doubled issue.
  const keptThenChanged = stage(csv(C1, changed), earlier());
  assert.deepEqual(issueCodes(keptThenChanged), [
    ['DUPLICATE_TRANSACTION'],
    ['CONFLICTING_TRANSACTION'],
  ]);

  // Changed copy first, staged copy second: row 2 is a plain duplicate of the staged one.
  const changedThenKept = stage(csv(changed, C1), earlier());
  assert.deepEqual(issueCodes(changedThenKept), [
    ['CONFLICTING_TRANSACTION'],
    ['DUPLICATE_TRANSACTION'],
  ]);
  assert.equal(changedThenKept.lines[1].status, 'WARNING');
  assert.equal(changedThenKept.lines[1].duplicate, true);

  // A line whose reference failed validation never enters dedupe.
  const badRef = C1.replace('GHN-BATCH-7', `"${'R'.repeat(141)}"`);
  const bad = stage(csv(C1, badRef));
  assert.deepEqual(issueCodes(bad), [[], ['INVALID_FORMAT']]);
  assert.equal(bad.lines[1].canonical_sha256, null);
});

test('AC-IMP-05-02/03 review round 1: offsets above 14:00 and a bare ".csv" name are refused', () => {
  assert.equal(readInstant('2026-11-30T10:00:00+14:30'), null);
  assert.equal(readInstant('2026-11-30T10:00:00-14:59'), null);
  assert.equal(readInstant('2026-11-30T10:00:00+14:00'), '2026-11-29T20:00:00.000Z');
  assert.equal(readInstant('2026-11-30T10:00:00-13:59'), '2026-11-30T23:59:00.000Z');
  for (const file_name of ['.csv', ' .csv ', '.CSV']) {
    assert.throws(
      () => bankStatementInput({ file_name, content_base64: 'QUJD' }),
      (e: unknown) => e instanceof CanonicalApiException
    );
  }
  assert.equal(
    bankStatementInput({ file_name: 'a.csv', content_base64: 'QUJD' }).file_name,
    'a.csv'
  );
});

const lineCodes = (r: ReturnType<typeof stage>) => r.lines.map((l) => l.issues.map((x) => x.code));

test('AC-IMP-05-02/04 review round 3: cells are kept as written and empty surplus cells block', () => {
  // BR-BNK-01: a reference with a leading space is another reference, so the copy conflicts.
  const spaced = stage(csv(C1, C1.replace('GHN-BATCH-7', '" GHN-BATCH-7"')));
  assert.equal(spaced.lines[1].transfer_reference, ' GHN-BATCH-7');
  assert.deepEqual(lineCodes(spaced), [[], ['CONFLICTING_TRANSACTION']]);
  assert.equal(spaced.summary.status, 'BLOCKED');
  // An extra cell blocks even when it is empty.
  const bare = 'transaction_id,posted_at,amount_vnd,direction';
  const extra = stage(`${bare}\r\nTX1,2026-11-30T10:00:00Z,100,CREDIT,`);
  assert.deepEqual(extra.lines[0].issues, [
    { field: 'row_structure', code: 'EXTRA_COLUMNS', severity: 'BLOCKING' },
  ]);
  assert.equal(extra.summary.status, 'BLOCKED');
  // The shared reader keeps its defaults for FEAT-COM-04 and carrier statements.
  assert.deepEqual({ ...parseCsv('a,b\r\n " x ",y,\r\n').rows[0] }, { a: 'x', b: 'y' });
});

test('AC-IMP-05-02 review round 3: RFC 3339 fractions of any length are exact instants', () => {
  assert.equal(readInstant('2026-11-30T10:00:00.123456Z'), '2026-11-30T10:00:00.123456Z');
  assert.equal(
    readInstant('2026-11-30T17:00:00.1234567890+07:00'),
    '2026-11-30T10:00:00.123456789Z'
  );
  assert.equal(readInstant('2026-11-30T10:00:00.1Z'), '2026-11-30T10:00:00.100Z');
  assert.equal(readInstant('2026-11-30T10:00:00.Z'), null);
  assert.equal(readInstant('2026-11-30T10:00:00.123456'), null);
  // Sub-millisecond digits are never rounded away, so such copies conflict instead of matching.
  const micro = C1.replace('09:15:00+07:00', '09:15:00.1234+07:00');
  const other = C1.replace('09:15:00+07:00', '09:15:00.1235+07:00');
  assert.deepEqual(lineCodes(stage(csv(micro, other))), [[], ['CONFLICTING_TRANSACTION']]);
});

function pendingRequest(text: string) {
  const req = Object.assign(new PassThrough(), {
    method: 'POST',
    url: '/api/v1/bank-statements/imports',
    headers: { 'content-type': 'application/json', 'content-length': String(text.length) },
  }) as unknown as BankBodyRequest;
  (req as unknown as PassThrough).end(text);
  return req;
}

test('AC-IMP-05-05 review round 3: a shopless session gets 403 before the body is read', async () => {
  let reader: (req: unknown, res: unknown, next: () => void) => void = () => undefined;
  registerBankStatementBodyParser({ use: (fn: typeof reader) => (reader = fn) }, 1024);
  const req = pendingRequest('{not json');
  let nexted = false;
  reader(req, { writeHead: () => assert.fail('the reader never answers') }, () => (nexted = true));
  assert.equal(nexted, true);
  assert.equal(req.readableFlowing, null, 'the stream is left unread');
  assert.equal(req.headers['content-length'], undefined, 'the global JSON parser skips it');

  const controller = new BankStatementsController({
    importStatement: () => assert.fail('never imported'),
  } as never);
  const shopless = Object.assign(req, { actorContext: { userId: 'u1' } });
  await assert.rejects(
    controller.importStatement(shopless as never, {} as never),
    (e: unknown) => e instanceof CanonicalApiException && e.getStatus() === 403
  );
  assert.equal(req.readableFlowing, null, 'still unread after the 403');

  // With a shop, the body is read after the check: malformed JSON is 400, oversize 413.
  const shop = { userId: 'u1', merchantId: 'm1' };
  for (const [text, status] of [
    ['{not json', 400],
    [`{"x":"${'a'.repeat(70_000)}"}`, 413],
  ] as const) {
    const pending = pendingRequest(text);
    reader(pending, {}, () => undefined);
    await assert.rejects(
      controller.importStatement(
        Object.assign(pending, { actorContext: shop }) as never,
        {} as never
      ),
      (e: unknown) => e instanceof CanonicalApiException && e.getStatus() === status
    );
  }
  const ok = pendingRequest('{"file_name":"a.csv"}');
  reader(ok, {}, () => undefined);
  assert.deepEqual(await readBankStatementBody(ok), { file_name: 'a.csv' });
});

test('AC-IMP-05-02 review round 4: years 0001-0099, long zero runs and edge tabs in a name', () => {
  assert.equal(readInstant('0099-01-01T10:00:00.123456Z'), '0099-01-01T10:00:00.123456Z');
  assert.equal(readInstant('0099-02-29T10:00:00Z'), null);
  // A long inner run of zeros is scanned once: /0+$/ took tens of seconds here.
  const started = Date.now();
  const long = readInstant(`2026-11-30T10:00:00.${'0'.repeat(200_000)}1Z`);
  assert.ok(long?.endsWith('1Z'));
  assert.ok(Date.now() - started < 1000);
  const [line] = readBankStatement(
    'transaction_id,posted_at,amount_vnd,direction,transfer_reference,counterparty_name\n' +
      'TX1,2026-11-30T10:00:00Z,100,CREDIT,REF,"Alice\t"\n'
  );
  assert.equal(line.counterparty_name_masked, null);
  assert.deepEqual(
    line.issues.find((i) => i.field === 'counterparty_name'),
    { field: 'counterparty_name', code: 'INVALID_FORMAT', severity: 'WARNING' }
  );
});

test('AC-IMP-05-02/03 review rounds 5-6: control characters hidden by trim() are still refused', () => {
  const header =
    'transaction_id,posted_at,amount_vnd,direction,transfer_reference,counterparty_name\n';
  const [tabName] = readBankStatement(`${header}TX1,2026-11-30T10:00:00Z,100,CREDIT,REF,"\t"\n`);
  assert.equal(tabName.counterparty_name_masked, null);
  assert.ok(
    tabName.issues.some((i) => i.field === 'counterparty_name' && i.severity === 'WARNING')
  );
  const [tabId] = readBankStatement(`${header}"\tTX1",2026-11-30T10:00:00Z,100,CREDIT,REF,\n`);
  assert.ok(tabId.issues.some((i) => i.field === 'transaction_id'));
  const [crlf] = readBankStatement(
    `${header.replace('\n', '\r\n')}TX1,2026-11-30T10:00:00Z,100,CREDIT,REF,\r\n`
  );
  assert.ok(!crlf.issues.some((i) => i.field === 'transaction_id'));
  assert.throws(
    () => bankStatementInput({ file_name: '\tstatement.csv', content_base64: 'eA==' }),
    (error: unknown) =>
      error instanceof CanonicalApiException &&
      JSON.stringify(error.getResponse()).includes('file_name')
  );
});

test('AC-IMP-05-02 review round 7: a blank record wider than the header blocks', () => {
  const header = 'transaction_id,posted_at,amount_vnd,direction\n';
  const lines = readBankStatement(`${header}TX1,2026-11-30T10:00:00Z,100,CREDIT\n,,,,\n`);
  assert.equal(lines.length, 2);
  assert.ok(lines[1].issues.some((i) => i.code === 'EXTRA_COLUMNS'));
  assert.equal(readBankStatement(`${header}TX1,2026-11-30T10:00:00Z,100,CREDIT\n,,,\n`).length, 1);
});
