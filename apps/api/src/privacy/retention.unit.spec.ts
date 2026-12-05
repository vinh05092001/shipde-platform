import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { parseRetentionBody } from './retention-body-parser';
import { retentionInput } from './retention-input';
import { RetentionController } from './retention.controller';
import { RetentionExceptionFilter } from './retention.filter';
import type { RetentionService } from './retention.service';

/** The input as the route-scoped reader hands it over: parsed body plus the decoded text. */
function fieldOf(raw: string): string | undefined {
  try {
    retentionInput(JSON.parse(raw), raw);
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    assert.equal(err.code, 'VALIDATION_ERROR');
    assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET-MARKER/);
    return err.fields?.[0]?.field;
  }
  return undefined;
}

test('AC-SEC-01-02 rejects each invalid body by field name without echoing values', () => {
  const cases: [string, string][] = [
    [
      '{"data_class":"EXPORT_FILES","retention_days":90,"merchant_id":"SECRET-MARKER"}',
      'merchant_id',
    ],
    ['{"data_class":"EXPORT_FILES","retention_days":90,"":1}', ''],
    ['{"data_class":"SECRET-MARKER","retention_days":90}', 'data_class'],
    ['{"retention_days":90}', 'data_class'],
    ['{"data_class":"EXPORT_FILES"}', 'retention_days'],
    ['{"data_class":"EXPORT_FILES","retention_days":29}', 'retention_days'],
    ['{"data_class":"EXPORT_FILES","retention_days":3651}', 'retention_days'],
    ['{"data_class":"EXPORT_FILES","retention_days":"90"}', 'retention_days'],
    ['{"data_class":"EXPORT_FILES","retention_days":true}', 'retention_days'],
    // JSON.parse turns each of these literals into the integer 90 or 365.
    ['{"data_class":"EXPORT_FILES","retention_days":90.0}', 'retention_days'],
    ['{"data_class":"EXPORT_FILES","retention_days":365.00000000000001}', 'retention_days'],
    ['{"data_class":"EXPORT_FILES","retention_days":9e1}', 'retention_days'],
    // JSON.parse keeps only the last duplicate.
    ['{"data_class":"EXPORT_FILES","retention_days":30,"retention_days":90}', 'retention_days'],
    [
      '{"data_class":"SECRET-MARKER","data_class":"EXPORT_FILES","retention_days":90}',
      'data_class',
    ],
    [
      '{"data_class":"EXPORT_FILES","retention_d\\u0061ys":30,"retention_days":90}',
      'retention_days',
    ],
    ['{"data_class":"EXPORT_FILES","retention_days":{"n":90}}', 'retention_days'],
    ['[]', 'body'],
  ];
  for (const [raw, field] of cases) assert.equal(fieldOf(raw), field, raw);
  assert.equal(fieldOf('{ "data_class" : "EVIDENCE_MEDIA" , "retention_days" : 3650 }'), undefined);
  const raw = '{"retention_days":null,"data_class":"SOURCE_ORDER_PII"}';
  assert.deepEqual(retentionInput(JSON.parse(raw), raw), {
    data_class: 'SOURCE_ORDER_PII',
    retention_days: null,
  });
});

test('AC-SEC-01-02 the route reader accepts only UTF-8 application/json text', () => {
  const ok = Buffer.from('{"data_class":"EXPORT_FILES","retention_days":30}');
  assert.equal(parseRetentionBody('application/json; charset=utf-8', ok).text, ok.toString());
  assert.throws(() => parseRetentionBody('text/plain', ok));
  assert.throws(() => parseRetentionBody('application/json; charset=latin1', ok));
  assert.throws(() => parseRetentionBody('application/json', Buffer.alloc(0)));
  assert.throws(() => parseRetentionBody('application/json', Buffer.from([0x7b, 0xff, 0x7d])));
});

function run(exception: unknown) {
  const sent: { status?: number; body?: Record<string, unknown>; etag?: boolean } = {};
  const res = {
    setHeader: () => res,
    status(code: number) {
      sent.status = code;
      return res;
    },
    json() {
      sent.etag = true;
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
  const original = console.error;
  const logs: string[] = [];
  console.error = (line: string) => void logs.push(line);
  try {
    new RetentionExceptionFilter().catch(exception, host);
  } finally {
    console.error = original;
  }
  return { ...sent, logs };
}

test('AC-SEC-01-06 every error is a canonical envelope; failures give and log no detail', () => {
  const invalid = run(
    new CanonicalApiException(400, 'VALIDATION_ERROR', 'x', false, undefined, [
      { field: 'retention_days', code: 'INVALID_VALUE', message: 'm', value: 'SECRET-MARKER' },
    ] as never)
  );
  assert.equal(invalid.status, 400);
  assert.equal(invalid.etag, undefined);
  assert.deepEqual(invalid.body?.meta, { correlation_id: 'corr-unit-1' });
  assert.doesNotMatch(JSON.stringify(invalid.body), /SECRET-MARKER/);

  const expired = run(new CanonicalApiException(401, 'SESSION_INVALID', 'x'));
  assert.equal((expired.body?.error as { next_action: string }).next_action, 'LOGIN');

  const crash = run(new Error('relation "retention_policies" SECRET-MARKER'));
  assert.equal(crash.status, 500);
  assert.equal((crash.body?.error as { code: string }).code, 'INTERNAL_ERROR');
  assert.doesNotMatch(JSON.stringify(crash.body), /SECRET-MARKER|retention_policies|stack/);
  assert.equal(crash.logs.length, 1);
  assert.doesNotMatch(crash.logs[0], /SECRET-MARKER|corr-unit-1/);
  assert.match(crash.logs[0], /"error":"Error"/);
});

test('AC-SEC-01-05 a session without a shop is 403 before the body is read or a row touched', async () => {
  let calls = 0;
  const service = { list: () => calls++, set: () => calls++ } as unknown as RetentionService;
  const controller = new RetentionController(service);
  const req = { actorContext: { userId: 'u1', merchantId: null }, body: '!', retentionRaw: '!' };
  for (const call of [
    () => controller.list(req as never, {} as never),
    () => controller.set(req as never, {} as never),
  ]) {
    await assert.rejects(call, (err: unknown) => {
      assert.ok(err instanceof CanonicalApiException);
      return err.getStatus() === 403 && err.code === 'FORBIDDEN';
    });
  }
  assert.equal(calls, 0);
});
