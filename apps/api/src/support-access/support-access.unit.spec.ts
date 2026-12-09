import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpException, type ArgumentsHost } from '@nestjs/common';
import type { SupportAccessGrant as GrantRow } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { parseSupportAccessBody } from './support-access-body-parser';
import { SupportAccessController } from './support-access.controller';
import { SupportAccessExceptionFilter } from './support-access.filter';
import { grantInput, readFlatJson } from './support-access.input';
import { toGrant, type SupportAccessService } from './support-access.service';

function fieldOf(fn: () => unknown) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    const { field, code } = (
      err.getResponse() as { error: { fields: { field: string; code: string }[] } }
    ).error.fields[0];
    return { field, code };
  }
  assert.fail('expected a validation error');
}

const body = (text: string) => grantInput(readFlatJson(text));

test('AC-SEC-02-02 the create body is strict: exact integers, closed purposes, no extra keys', () => {
  assert.deepEqual(body('{"purpose":"ONBOARDING","duration_hours":24}'), {
    purpose: 'ONBOARDING',
    duration_hours: 24,
    scope: 'READ_ONLY',
  });
  // JSON.parse would round this to 24 and keep the last of two repeated keys.
  assert.deepEqual(
    fieldOf(() => body('{"purpose":"ONBOARDING","duration_hours":24.0000000000000001}')),
    {
      field: 'duration_hours',
      code: 'INVALID_VALUE',
    }
  );
  assert.throws(() => readFlatJson('{"purpose":"ONBOARDING","purpose":"SUPPORT_REQUEST"}'));
  assert.throws(() => readFlatJson('{"purpose":"ONBOARDING","\\u0070urpose":"X"}'));
  assert.throws(() => readFlatJson('{"purpose":{"x":1}}'));
  assert.throws(() => readFlatJson('{"purpose":"ONBOARDING",}'));
  assert.throws(() => readFlatJson('{} x'));
  const unknown = fieldOf(() =>
    body('{"purpose":"ONBOARDING","duration_hours":2,"merchant_id":"shop-0901234567"}')
  );
  assert.deepEqual(unknown, { field: 'body', code: 'UNKNOWN_FIELD' });
  const proto = fieldOf(() => body('{"purpose":"ONBOARDING","duration_hours":2,"__proto__":1}'));
  assert.equal(proto.code, 'UNKNOWN_FIELD');
  assert.equal(fieldOf(() => body('{"purpose":"ROOT","duration_hours":2}')).field, 'purpose');
  assert.equal(
    fieldOf(() => body('{"purpose":"ONBOARDING","duration_hours":73}')).code,
    'OUT_OF_RANGE'
  );
  assert.equal(
    fieldOf(() => body('{"purpose":"ONBOARDING","duration_hours":"2"}')).field,
    'duration_hours'
  );
  assert.equal(fieldOf(() => body('{"purpose":"ONBOARDING"}')).field, 'duration_hours');
});

test('AC-SEC-02-02 the body reader accepts JSON only on create and no body elsewhere', () => {
  const json = Buffer.from('{"purpose":"ONBOARDING","duration_hours":1}');
  assert.deepEqual(parseSupportAccessBody(false, undefined, Buffer.alloc(0)), {});
  assert.throws(() => parseSupportAccessBody(false, 'application/json', json));
  assert.throws(() => parseSupportAccessBody(true, 'text/plain', json));
  assert.throws(() =>
    parseSupportAccessBody(true, 'application/json', Buffer.from([0xef, 0xbb, 0xbf, ...json]))
  );
  assert.equal(
    (
      parseSupportAccessBody(true, 'application/json; charset=utf-8', json) as {
        duration_hours: number;
      }
    ).duration_hours,
    1
  );
});

test('AC-SEC-02-03 a session without a shop is refused before its body is read', async () => {
  const controller = new SupportAccessController({} as SupportAccessService);
  const platform = { merchantId: null, actorContext: { userId: 'u', role: 'PLATFORM_ADMIN' } };
  const refused = (err: unknown) => err instanceof CanonicalApiException && err.getStatus() === 403;
  await assert.rejects(controller.create(platform as never, {} as never, { bad: 1 }), refused);
  await assert.rejects(controller.revoke(platform as never, {} as never), refused);
});

test('AC-SEC-02-05 status is derived at read time: active, expired, revoked', () => {
  const now = new Date('2026-12-03T10:00:00Z');
  const row = {
    id: 'g',
    merchant_id: 'm',
    purpose: 'ONBOARDING',
    scope: 'READ_ONLY',
    granted_by: 'u',
    granted_at: new Date('2026-12-03T09:00:00Z'),
    expires_at: new Date('2026-12-03T11:00:00Z'),
    revoked_by: null,
    revoked_at: null,
  } satisfies GrantRow;
  assert.equal(toGrant(row, now).status, 'ACTIVE');
  assert.equal(toGrant(row, new Date('2026-12-03T11:00:00Z')).status, 'EXPIRED');
  const revoked = { ...row, revoked_by: 'u', revoked_at: now };
  assert.deepEqual(
    { status: toGrant(revoked, now).status, revoked_at: toGrant(revoked, now).revoked_at },
    { status: 'REVOKED', revoked_at: '2026-12-03T10:00:00.000Z' }
  );
});

function run(exception: unknown) {
  const out: { status?: number; headers: Record<string, string>; body?: string } = { headers: {} };
  const res = {
    status(s: number) {
      out.status = s;
      return res;
    },
    setHeader(k: string, v: string) {
      out.headers[k.toLowerCase()] = v;
      return res;
    },
    end(b: string) {
      out.body = b;
    },
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId: 'phone-0901234567' }),
      getResponse: () => res,
    }),
  } as unknown as ArgumentsHost;
  new SupportAccessExceptionFilter().catch(exception, host);
  return { ...out, json: JSON.parse(out.body ?? 'null') };
}

test('AC-SEC-02-06 errors are canonical and never leak detail', (t) => {
  const logs: string[] = [];
  t.mock.method(console, 'error', (line: string) => logs.push(line));
  const crash = run(new Error('connect 10.0.0.5 password=hunter2'));
  assert.equal(crash.status, 500);
  assert.equal(crash.json.error.code, 'INTERNAL_ERROR');
  assert.equal(crash.json.meta.correlation_id, 'phone-0901234567');
  assert.equal(crash.headers['cache-control'], 'private, no-store');
  assert.doesNotMatch(crash.body ?? '', /hunter2|10\.0\.0\.5/);
  assert.equal(logs.length, 1);
  assert.doesNotMatch(logs[0], /hunter2|0901234567/);
  const session = run(new CanonicalApiException(401, 'SESSION_INVALID', 'expired'));
  assert.equal(session.json.error.next_action, 'LOGIN');
  const upstream = run(new HttpException('Bad Gateway', 502));
  assert.deepEqual([upstream.status, upstream.json.error.code], [503, 'SERVICE_UNAVAILABLE']);
  const plain = run(new HttpException({ error: 'Not Found', echoed: 'x' }, 404));
  assert.deepEqual([plain.status, plain.json.error.code], [404, 'HTTP_ERROR']);
});
